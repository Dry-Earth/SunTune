# Changelog

## 0.3.3

- 移除 WebUI 的“调控”卡片和顶部“刷新”按钮：页面进入时自动读取一次，CDT 写入后自动刷新；不再显示运行时频率 profile 和烤机按钮，避免误操作。
- 修复 GPU 负载显示为空：`gpu_busy_percentage` 返回 `16 %` 这类带单位字符串，CLI 原先按纯数字解析导致 JSON 为 `null`；现在提取前导数字，`report --json`、`analyze`、`stress` 均正常显示。

## 0.3.2

- 修复 WebUI 进入时白屏约 3 秒：首次刷新会在首帧绘制之后再启动，静态页面先显示，“读取中…”后再填充数据。
- 修复按钮点击无反馈：点击后立即显示“执行中…”，顶部状态行同步提示，并保持至少 350ms 可见忙碌态。
- 命令完成后顶部显示“完成: <按钮名> · 时间（结果见输出）”；“刷新”按钮也显示“刷新中…”。
- 减少等待：只有会改变状态的命令才在后台刷新报告；“查看状态/备份”等不再重复跑完整 `report --json`。

## 0.3.1

- 修复 WebUI 命令输出在 SukiSU Nova 上只显示最后一行的问题：桥接接口只返回 stdout 末行，WebUI 现在将完整输出编码为单行 base64 后再解码展示。
- “查看状态”等按钮现在可以在输出区显示完整的多行 CDT 状态，不再只有最后一行。

## 0.3.0

- WebUI 新增只读的「CDT 平台键表」：分区状态（stock / slt_enabled / legacy_v6 / corrupt）、Platform Key 7、平台版本号、完整键表、布局与校验结果、原厂备份大小与 SHA-256 前缀；不写分区。
- `suntune report --json` 的 `cdt` 对象新增 `disk` / `key7` / `backup_status` / `platform` / `keys` / `layout` / `layout_check`；缺 `cdt_tool` 或无权限时字段为空，不影响 JSON 其他部分。
- 说明文档补充：CPU 降压没有幅度参数（固件冷启动重算），GPU 的 `steps` 才是可选的档位。

## 0.2.1

- 修复 WebUI 频率单位错误：CPU 的 `scaling_*_freq` 是 kHz、GPU 是 Hz，之前统一按 Hz 换算，显示成 `1.0 MHz / 3.2 MHz`；现在分别显示 `1.02 GHz / 3.21 GHz` 和 `650 MHz`。
- 修复 WebUI 空值显示：GPU 温度/负载/pwrlevel 为 `null` 时显示 `-`，不再出现 `温度 0.0 °C`、`负载 %`。
- 修复 WebUI 输出被刷新覆盖：点“查看状态/备份/降压”后日志会被 `refresh()` 的“就绪”冲掉；现在刷新只更新顶部状态行（`已刷新 HH:MM:SS`），命令输出保留在“输出”里。
- 修复移动端整页横向滚动：`.grid` 用 `minmax(0, 1fr)` + `min-width: 0`，表格只在卡片内横向滚动，不再把整个页面撑宽。
- 危险操作（performance / CDT 写入 / 还原 / reset）改为**两次点击确认**（5 秒内），不再依赖 `confirm()` 对话框，避免部分 WebUI 不弹窗导致按钮“点了没反应”。
- WebUI 找不到 `suntune` 或报告不是合法 JSON 时给出明确提示，不再整页空白。
- GPU 频率表改为 `180 / 267 / 462 / 650 / 820 MHz` 形式，便于阅读。

## 0.2.0

- 安全：CDT 写入前检查设备/SoC/电量/SELinux/备份 SHA/分区状态（`CDT_DISK`），不满足条件拒绝写入（`--force` 可覆盖设备/电量/SHA 检查，但仍拒绝损坏/legacy 状态）；未知状态同样拒绝。
- 安全：运行时基线保存内核/设备/SoC/policy 数量；OTA/换内核后恢复会拒绝，需 `--force`；新增 `reset --forget` / `profile reset --forget`。
- 新增 `suntune cdt plan`（只读预检）、`cdt export`（导出备份到 `/sdcard/Download`）、`cdt restore --from-file`。
- 新增 `stress --max-temp C` 与低电量保护；烤机超过温度上限自动停止。
- `analyze` 增加电量、SELinux、基线状态、GPU 温度 °C 显示；`report --json` 增加 `system` 与备份 SHA/大小。
- WebUI 动态探测模块路径，增加状态行、performance 二次确认；卸载时清理固定入口但保留 CDT 备份。
- 安装时检查 arm64 与 hummer/SM8750；`module.prop` 增加 `updateJson`，支持管理器更新。
- `lineage-vendor-boot`：新增 `verify` 命令逐字节确认只改 pwrlevel 值；未知 `qcom,level` 跳过；OC 上限改为 1300MHz；工作流改用严格校验并上传 `verify.txt`。
- 新增 `lineage-vendor-boot` 工作流与 `tools/patch-vendor-boot.mjs`：从官方 LineageOS hummer 构建下载 `vendor_boot.img`，校验 SHA-256，原地修改 13 个 DTB 的 GPU pwrlevel，输出可直接 `fastboot flash vendor_boot` 的 UV/OC 镜像；默认发布 `vb-<日期>-<mode>-<run>` pre-release。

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
