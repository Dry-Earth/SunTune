#!/system/bin/sh
# SPDX-License-Identifier: Apache-2.0
# Optional boot-time profile.  Nothing is applied unless config.env contains
# SUNTUNE_PROFILE=...; undervolting is never enabled automatically.

MODDIR=${0%/*}
STATE=/data/adb/suntune

mkdir -p "$STATE" 2>/dev/null

i=0
while [ "$(getprop sys.boot_completed 2>/dev/null)" != "1" ] && [ "$i" -lt 90 ]; do
	sleep 2
	i=$((i + 1))
done

if [ -f "$STATE/config.env" ]; then
	# shellcheck disable=SC1090
	. "$STATE/config.env"
fi

if [ -n "${SUNTUNE_PROFILE:-}" ]; then
	"$MODDIR/bin/suntune" profile "$SUNTUNE_PROFILE" >>"$STATE/service.log" 2>&1
fi
