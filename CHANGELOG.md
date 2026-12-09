# Changelog

## Unreleased

- 新增 `lineage-vendor-boot` 工作流：从官方 LineageOS hummer 构建下载 `vendor_boot.img`，校验 SHA-256，原地修改 13 个 DTB 的 GPU pwrlevel，输出可直接 `fastboot flash vendor_boot` 的 UV/OC 镜像；默认发布 `vb-<日期>-<mode>-<run>` pre-release。
- 新增 `tools/patch-vendor-boot.mjs`：解析 vendor_boot v4 头与 FDT，支持 uv/oc、按 bin 选择、变更记录；只改属性值，镜像大小/布局不变。
- README 补充 boot.img / dtbo.img / vendor_boot.img 的区别与刷入/回滚流程。

## 0.1.1

- 模块 zip 打包 `LICENSE` / `NOTICE`，与 Apache-2.0 的二进制分发要求一致。
- `.sha256` 改为相对文件名，下载到同一目录后可直接 `sha256sum -c`。
- WebUI 使用模块绝对路径调用 `suntune`，避免 PATH 问题。

## 0.1.0

- 新增 `suntune` CLI：CPU/GPU/热区/内核自动分析，`report --json`。
- 新增 `performance` / `powersave` / `balanced` / `reset` 运行时 profile。
- 新增 `suntune-stress`（arm64，整数/浮点、按核绑定）与 shell 忙循环回退。
- 新增 CDT 状态/备份/Key 7 写入/还原/自检，`cdt_tool` 来自 SunTuner（Apache-2.0）。
- 新增 KernelSU/APatch WebUI 仪表盘。
- 新增 `tools/dts-tune.mjs`：GPU speed-bin / pwrlevel 列表，RPMh level 降压与同电压超频 DTS 生成。
- 新增 GitHub Actions：NDK 编译 arm64 二进制、模块 zip、DTS smoke test、tag 自动发布。
