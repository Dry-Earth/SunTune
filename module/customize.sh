#!/system/bin/sh
# SPDX-License-Identifier: Apache-2.0
# Magisk / KernelSU / APatch module installer hook.

SKIPUNZIP=0

if ! command -v ui_print >/dev/null 2>&1; then
	ui_print() { echo "$@"; }
fi
if ! command -v abort >/dev/null 2>&1; then
	abort() { echo "$@" >&2; exit 1; }
fi

arch=${ARCH:-$(getprop ro.product.cpu.abi 2>/dev/null)}
case "$arch" in
arm64*) ;;
*)
	abort "SunTune 只提供 arm64 二进制（当前 ARCH=${arch:-未知}）"
	;;
esac

ui_print "- SunTune 0.3.0"
ui_print "- 设备: $(getprop ro.product.device 2>/dev/null) / SoC: $(getprop ro.soc.model 2>/dev/null)"
ui_print "- 内核: $(uname -r)"

case "$(getprop ro.product.device 2>/dev/null)" in
hummer | OP60EBL1 | PKR110) ;;
*) ui_print "!! 警告: 当前设备不是 hummer，CDT 写入会被 CLI 拒绝（除非 --force）" ;;
esac

case "$(getprop ro.soc.model 2>/dev/null)" in
SM8750 | sm8750 | SM8750-AB) ;;
*) ui_print "!! 警告: 当前 SoC 不是 SM8750，CDT 写入会被 CLI 拒绝（除非 --force）" ;;
esac

chmod 0755 "$MODPATH/bin/suntune" 2>/dev/null
chmod 0755 "$MODPATH/bin/cdt_tool" 2>/dev/null
chmod 0755 "$MODPATH/bin/suntune-stress" 2>/dev/null
chmod 0755 "$MODPATH"/*.sh 2>/dev/null
chmod 0644 "$MODPATH/module.prop" 2>/dev/null
chmod -R 0755 "$MODPATH/webroot" 2>/dev/null

mkdir -p /data/adb/suntune/bin
chmod 0700 /data/adb/suntune 2>/dev/null
cat >/data/adb/suntune/bin/suntune <<'EOF'
#!/system/bin/sh
exec /data/adb/modules/suntune/bin/suntune "$@"
EOF
chmod 0755 /data/adb/suntune/bin/suntune

ui_print "- 安装完成。命令行: su -c '/data/adb/suntune/bin/suntune analyze'"
ui_print "- 首次使用 CDT 降压前请先: /data/adb/suntune/bin/suntune cdt backup"
