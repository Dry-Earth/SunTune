// SPDX-License-Identifier: GPL-2.0-only
/*
 * SunTune SCMI PERF probe (read-only).
 *
 * Registers a second SCMI PERF client under its own device name, then prints
 * the PERF protocol version, the protocol attributes and the raw
 * DESCRIBE_LEVELS payload of the first level of each domain.  The payload dump
 * is what tells us whether this firmware uses the v3 (16-byte) or v4
 * (20-byte) level record, so the reader can pick the right parser.
 *
 * It never writes to firmware, the CDT partition or any block device.
 */

#include <linux/ktime.h>
#include <linux/module.h>
#include <linux/mutex.h>
#include <linux/scmi_protocol.h>
#include <linux/slab.h>
#include <linux/sysfs.h>

#include "protocols.h"

#define PROBE_DOMAINS 2U
#define PROBE_DESCRIBE_LEVELS 0x04U
#define PROBE_DUMP_BYTES 48U

static void probe_dump(const struct scmi_protocol_handle *ph)
{
	struct scmi_xfer *t;
	u32 version = 0;
	u32 attrs = 0;
	int ret;
	u32 dom;

	ret = ph->xops->version_get(ph, &version);
	dev_info(ph->dev,
		 "SUNTUNE_PROBE version rc=%d raw=0x%08x major=%u minor=%u\n",
		 ret, version, (u16)(version >> 16), (u16)(version & 0xffff));

	ret = ph->xops->xfer_get_init(ph, PROTOCOL_ATTRIBUTES, 0, 16, &t);
	if (ret) {
		dev_info(ph->dev, "SUNTUNE_PROBE attributes init rc=%d\n", ret);
		return;
	}
	ret = ph->xops->do_xfer(ph, t);
	if (!ret && t->rx.len >= 16)
		attrs = get_unaligned_le32(t->rx.buf);
	ph->xops->xfer_put(ph, t);
	dev_info(ph->dev,
		 "SUNTUNE_PROBE attributes rc=%d raw=0x%08x domains=%u power_unit=%u\n",
		 ret, attrs, attrs & 0xffff, (attrs >> 16) & 0x3);

	for (dom = 0; dom < PROBE_DOMAINS; dom++) {
		u16 returned = 0;
		u16 remaining = 0;
		const u8 *rec;
		size_t dump;

		ret = ph->xops->xfer_get_init(ph, PROBE_DESCRIBE_LEVELS, 8, 0, &t);
		if (ret) {
			dev_info(ph->dev, "SUNTUNE_PROBE dom%u init rc=%d\n", dom, ret);
			continue;
		}
		put_unaligned_le32(dom, t->tx.buf);
		put_unaligned_le32(0, (u8 *)t->tx.buf + 4);
		ret = ph->xops->do_xfer(ph, t);
		if (ret) {
			dev_info(ph->dev, "SUNTUNE_PROBE dom%u xfer rc=%d\n", dom, ret);
			ph->xops->xfer_put(ph, t);
			continue;
		}
		if (t->rx.len >= 4) {
			returned = get_unaligned_le16(t->rx.buf);
			remaining = get_unaligned_le16((u8 *)t->rx.buf + 2);
		}
		dev_info(ph->dev,
			 "SUNTUNE_PROBE dom%u rx_len=%zu returned=%u remaining=%u rec_size=%zu\n",
			 dom, t->rx.len, returned, remaining,
			 returned ? (t->rx.len - 4) / returned : 0);
		if (t->rx.len > 4 && returned) {
			rec = (const u8 *)t->rx.buf + 4;
			dump = min_t(size_t, t->rx.len - 4, PROBE_DUMP_BYTES);
			dev_info(ph->dev, "SUNTUNE_PROBE dom%u raw=%*ph\n",
				 dom, (int)dump, rec);
			dev_info(ph->dev,
				 "SUNTUNE_PROBE dom%u w0=%u w1=%u w2=%u h6=%u\n",
				 dom, get_unaligned_le32(rec),
				 get_unaligned_le32(rec + 4),
				 get_unaligned_le32(rec + 8),
				 t->rx.len >= 18 ? get_unaligned_le16(rec + 12) : 0);
			if (t->rx.len >= 24)
				dev_info(ph->dev,
					 "SUNTUNE_PROBE dom%u v4_freq=%u v4_index=%u\n",
					 dom, get_unaligned_le32(rec + 12),
					 get_unaligned_le32(rec + 16));
		}
		ph->xops->xfer_put(ph, t);
	}
}

static int probe_probe(struct scmi_device *sdev)
{
	const void *ops;
	struct scmi_protocol_handle *ph;

	if (!sdev->handle)
		return -EPROBE_DEFER;
	ops = sdev->handle->devm_protocol_get(sdev, SCMI_PROTOCOL_PERF, &ph);
	if (IS_ERR(ops))
		return PTR_ERR(ops);
	if (!ph || !ph->xops || !ph->xops->version_get ||
	    !ph->xops->xfer_get_init || !ph->xops->do_xfer ||
	    !ph->xops->xfer_put)
		return -EOPNOTSUPP;

	probe_dump(ph);
	return 0;
}

static const struct scmi_device_id probe_id_table[] = {
	{ .protocol_id = SCMI_PROTOCOL_PERF, .name = "suntune-probe" },
	{ }
};
MODULE_DEVICE_TABLE(scmi, probe_id_table);

static struct scmi_driver probe_driver = {
	.name = "suntune-probe",
	.probe = probe_probe,
	.id_table = probe_id_table,
};
module_scmi_driver(probe_driver);

MODULE_LICENSE("GPL");
MODULE_DESCRIPTION("SunTune read-only SCMI PERF probe");
