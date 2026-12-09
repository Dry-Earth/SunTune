#!/system/bin/sh
# SPDX-License-Identifier: Apache-2.0
# Restore runtime knobs on module removal, but keep /data/adb/suntune so the
# original CDT backup is never lost.

MODDIR=${0%/*}
if [ -x "$MODDIR/bin/suntune" ]; then
	"$MODDIR/bin/suntune" reset >/dev/null 2>&1
fi

# Remove the stable CLI wrapper, but keep /data/adb/suntune (CDT backup,
# original.env, logs) so an uninstall can never destroy the recovery image.
rm -f /data/adb/suntune/bin/suntune
rmdir /data/adb/suntune/bin 2>/dev/null || true
