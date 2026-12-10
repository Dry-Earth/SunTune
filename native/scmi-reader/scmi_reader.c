// SPDX-License-Identifier: GPL-2.0-only
/*
 * SunTune SCMI PERF level reader (read-only).
 *
 * Exposes a `snapshot` sysfs attribute on its own SCMI PERF device that
 * returns the firmware's level table as CSV:
 *
 *   # version=0x40000 domains=2 rec_size=20
 *   # domain,index,perf,power_uw,latency_us,freq_khz
 *   0,0,384000,12034,120,384000
 *
 * The record size is derived from the reply length, so the same module works
 * with the v3 (16-byte, no indicative frequency) and v4 (20-byte) layouts.
 * It only sends VERSION, ATTRIBUTES and DESCRIBE_LEVELS queries; nothing is
 * written to firmware or any block device.
 */

#include <linux/ktime.h>
#include <linux/module.h>
#include <linux/mutex.h>
#include <linux/scmi_protocol.h>
#include <linux/slab.h>
#include <linux/sysfs.h>

#include "protocols.h"

#define READER_DESCRIBE_LEVELS 0x04U
#define READER_MAX_DOMAINS 4U
#define READER_MAX_LEVELS 128U
#define READER_REC_MIN 12U

struct reader_dev {
	const struct scmi_protocol_handle *ph;
	struct mutex lock;
};

static int reader_attributes(const struct scmi_protocol_handle *ph, u32 *attrs)
{
	struct scmi_xfer *t;
	int ret;

	ret = ph->xops->xfer_get_init(ph, PROTOCOL_ATTRIBUTES, 0, 16, &t);
	if (ret)
		return ret;
	ret = ph->xops->do_xfer(ph, t);
	if (!ret && t->rx.len >= 16)
		*attrs = get_unaligned_le32(t->rx.buf);
	else if (!ret)
		ret = -EPROTO;
	ph->xops->xfer_put(ph, t);
	return ret;
}

static ssize_t snapshot_show(struct device *dev, struct device_attribute *attr,
			     char *buf)
{
	struct reader_dev *rd = dev_get_drvdata(dev);
	const struct scmi_protocol_handle *ph = rd->ph;
	u32 version = 0;
	u32 attrs = 0;
	u32 domains;
	u32 dom;
	size_t written = 0;
	int ret = 0;

	mutex_lock(&rd->lock);

	ret = ph->xops->version_get(ph, &version);
	if (ret)
		goto out;

	ret = reader_attributes(ph, &attrs);
	if (ret)
		goto out;

	domains = attrs & 0xffff;
	if (!domains)
		domains = 1;
	if (domains > READER_MAX_DOMAINS)
		domains = READER_MAX_DOMAINS;

	written += sysfs_emit_at(buf, written,
		"# version=0x%08x domains=%u power_unit=%u\n",
		version, domains, (attrs >> 16) & 0x3);
	written += sysfs_emit_at(buf, written,
		"# domain,index,perf,power_uw,latency_us,freq_khz\n");

	for (dom = 0; dom < domains; dom++) {
		u32 index = 0;
		u16 remaining = 1;

		while (remaining && index < READER_MAX_LEVELS) {
			struct scmi_xfer *t;
			const u8 *rec;
			size_t rec_size;
			u16 returned;
			u16 row;

			ret = ph->xops->xfer_get_init(ph, READER_DESCRIBE_LEVELS,
						      8, 0, &t);
			if (ret)
				goto out;

			put_unaligned_le32(dom, t->tx.buf);
			put_unaligned_le32(index, (u8 *)t->tx.buf + 4);
			ret = ph->xops->do_xfer(ph, t);
			if (ret) {
				ph->xops->xfer_put(ph, t);
				goto out;
			}
			if (t->rx.len < 4 + READER_REC_MIN) {
				ph->xops->xfer_put(ph, t);
				ret = -EPROTO;
				goto out;
			}
			returned = get_unaligned_le16(t->rx.buf);
			remaining = get_unaligned_le16((u8 *)t->rx.buf + 2);
			rec_size = returned ? (t->rx.len - 4) / returned : 0;
			if (!returned || rec_size < READER_REC_MIN ||
			    t->rx.len < 4 + returned * READER_REC_MIN) {
				ph->xops->xfer_put(ph, t);
				ret = -EPROTO;
				goto out;
			}
			if (PAGE_SIZE - written < 128) {
				ph->xops->xfer_put(ph, t);
				ret = -EOVERFLOW;
				goto out;
			}

			rec = (const u8 *)t->rx.buf + 4;
			for (row = 0; row < returned; row++, rec += rec_size, index++) {
				u32 perf = get_unaligned_le32(rec);
				u32 power = get_unaligned_le32(rec + 4);
				u16 latency = get_unaligned_le16(rec + 8);
				u32 freq = rec_size >= 20 ? get_unaligned_le32(rec + 12) : perf;

				if (!freq || !power)
					continue;
				written += sysfs_emit_at(buf, written,
					"%u,%u,%u,%u,%u,%u\n",
					dom, index, perf, power, latency, freq);
			}
			ph->xops->xfer_put(ph, t);
			if (!remaining)
				break;
		}
	}

out:
	mutex_unlock(&rd->lock);
	if (ret)
		return ret;
	return written;
}

static DEVICE_ATTR_RO(snapshot);

static struct attribute *reader_attrs[] = {
	&dev_attr_snapshot.attr,
	NULL,
};
ATTRIBUTE_GROUPS(reader);

static int reader_probe(struct scmi_device *sdev)
{
	const void *ops;
	struct scmi_protocol_handle *ph;
	struct reader_dev *rd;

	if (!sdev->handle)
		return -EPROBE_DEFER;
	ops = sdev->handle->devm_protocol_get(sdev, SCMI_PROTOCOL_PERF, &ph);
	if (IS_ERR(ops))
		return PTR_ERR(ops);
	if (!ph || !ph->xops || !ph->xops->version_get ||
	    !ph->xops->xfer_get_init || !ph->xops->do_xfer ||
	    !ph->xops->xfer_put)
		return -EOPNOTSUPP;

	rd = devm_kzalloc(&sdev->dev, sizeof(*rd), GFP_KERNEL);
	if (!rd)
		return -ENOMEM;
	rd->ph = ph;
	mutex_init(&rd->lock);
	dev_set_drvdata(&sdev->dev, rd);
	dev_info(&sdev->dev, "SUNTUNE_READER ready\n");
	return 0;
}

static const struct scmi_device_id reader_id_table[] = {
	{ .protocol_id = SCMI_PROTOCOL_PERF, .name = "suntune-reader" },
	{ }
};
MODULE_DEVICE_TABLE(scmi, reader_id_table);

static struct scmi_driver reader_driver = {
	.name = "suntune-reader",
	.probe = reader_probe,
	.id_table = reader_id_table,
	.driver = { .dev_groups = reader_groups },
};
module_scmi_driver(reader_driver);

MODULE_LICENSE("GPL");
MODULE_DESCRIPTION("SunTune read-only SCMI PERF level reader");
