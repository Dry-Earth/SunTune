# SunTune

面向 **一加 Ace 5 Pro（hummer / PKR110 / SM8750）** 与 **LineageOS 24** 的 Root 调校工具箱：

- 自动分析 CPU 簇、频点、调速器、GPU 频率表、pwrlevel、热区；
- 运行时频率/调速器/GPU 档位调校（performance / balanced / powersave）；
- CPU 浮点/整数烤机；
- **CDT Platform Key 7 冷启动降压**（真正的 CPU 降压路径）；
- **GPU pwrlevel 降压/超频**：直接原地补丁官方 `vendor_boot.img`，输出可 `fastboot flash` 的镜像；也保留 DTS 源码补丁给内核构建者。

> 先说清楚硬件限制：SM8750 的 CPU 电压由 **SCMI perf 固件**管理，GPU 电压由 **RPMh ARC level** 管理。LineageOS 内核在运行时**没有** `mV` 写接口，任何声称能在用户态直接给 CPU/GPU 写电压的 App 都是假的。真正的降压只有两条路：
>
> 1. CPU：写 CDT 的 Platform Key 7，让固件在冷启动重新跑 SLT/ACD；
> 2. GPU：改 `vendor_boot.img` 里 DTB 的 `qcom,gpu-pwrlevels` 的 `qcom,level`；官方镜像可以原地打补丁，直接刷。
>
> 本仓库把这两条路都做成了可审计的工具，而不是伪造一个“电压滑块”。

---

## 功能

| 命令 | 作用 |
|---|---|
| `suntune analyze` | CPU/GPU/热区/内核完整报告 |
| `suntune report --json` | WebUI 使用的结构化报告（含 CDT 键表状态） |
| `suntune profile performance` | CPU 锁最高频、GPU 锁 pwrlevel 0 |
| `suntune profile powersave` | CPU/GPU 降频上限 |
| `suntune profile balanced` / `reset` | 恢复首次保存的原厂设置 |
| `suntune reset --forget` | 删除基线文件（重新采样前） |
| `suntune stress --seconds 30 --type fp --max-temp 95` | 全核浮点烤机，超温自动停 |
| `suntune cdt plan` | 只读预检 CDT |
| `suntune cdt status` | 查看 CDT 分区状态 |
| `suntune cdt backup` | 备份原厂 CDT 到 `/data/adb/suntune/cdt-orig.bin` |
| `suntune cdt export` | 导出 CDT 备份到 `/sdcard/Download` |
| `suntune cdt uv --yes` | 写入 Platform Key 7（重启后生效） |
| `suntune cdt restore --yes` | 还原原厂 CDT（重启后撤销） |
| `suntune cdt restore --yes --from-file <img>` | 从指定镜像还原 |
| `suntune monitor` | 采样频率/温度 |
| Actions → `lineage-vendor-boot` | 下载官方 `vendor_boot.img`，生成可直接刷的 GPU UV/OC 镜像 |
| `node tools/patch-vendor-boot.mjs` | 本地对官方 `vendor_boot.img` 做原地 pwrlevel 补丁 |
| `node tools/dts-tune.mjs list` | 查看 GPU speed-bin / pwrlevel 表 |
| `node tools/dts-tune.mjs uv` | 生成 GPU 降压 DTS（源码模式） |
| `node tools/dts-tune.mjs oc` | 生成 GPU 同电压超频 DTS（源码模式） |

模块内还带一个 KernelSU / APatch WebUI，可以直接看 CPU/GPU/热区、CDT 平台键表和备份状态，并点按 profile。刷新只更新顶部状态行，命令输出保留在「输出」区；performance、CDT 写入/还原、reset 需要在 5 秒内点两次确认（不依赖系统对话框）。

---

## 安装

1. 从 **Actions → build → 最新一次运行** 下载 `SunTune-module` artifact，或从 Release 下载 `SunTune-0.3.0.zip`。
2. 在 KernelSU / APatch / Magisk 管理器里安装 zip。
3. 重启（模块本身不会自动改任何设置）。
4. 命令行：

```bash
su -c '/data/adb/suntune/bin/suntune analyze'
```

模块路径通常是 `/data/adb/modules/suntune`，`suntune` 在它的 `bin/` 下。安装脚本还会创建固定入口 `/data/adb/suntune/bin/suntune`，下文命令统一使用这个路径。

> 表格里的 `suntune` 是简写，等价于 `/data/adb/suntune/bin/suntune`。进入 root shell 后也可以 `export PATH=/data/adb/suntune/bin:$PATH`。

> WebUI 需要 KernelSU/APatch 的模块 WebUI 支持；如果打不开，直接用命令行。

---

## CPU 降压：CDT Platform Key 7

### 原理

CDT 分区里有一张平台键表。写入 **Key 7 = 1** 后，固件在**冷启动**阶段执行 SLT/ACD 校准，重新计算每个频点的电压。撤销时还原原厂 CDT 并重启。

这不是运行时调压，所以：

- 不需要 LineageOS 内核模块；
- 写入后必须**重启**才生效；
- 只改 CDT，不改 boot/dtbo/vendor；
- 备份和还原都在 App/CLI 外部完成，不依赖系统是否能进桌面。

### 在 WebUI 里看键表

WebUI 的「CDT / 冷启动降压」卡片会直接列出（等价于只读的 `suntune cdt status`，不会写分区）：

- 分区状态：`stock` 原厂 / `slt_enabled` 已启用 / `legacy_v6` 需还原 / `corrupt` 损坏
- `Platform Key 7`：`0` 未开启，`1` 已开启
- 平台版本号与完整键表，例如 `2=9  7=0 (SLT/ACD)`
- 布局与校验结果（`cdb_v7 · confirmed`）、原厂备份大小和 SHA-256 前缀

### 降多少？能选吗？

不能选。`cdt uv` 只有一个动作：把 Key 7 写成 1，固件在冷启动做 SLT/ACD 时自己决定每个频点降多少；用户态没有档位、没有 mV 参数，`CDT_KEYS` 里其他键也不会被改动。

CPU 侧只有「开」和「还原」两个状态；想要可调幅度只能走 GPU：vendor_boot 补丁的 `steps` 才是可选的 RPMh 档位数（1 档起）。

### 操作顺序

```bash
# 1. 只读预检
su -c '/data/adb/suntune/bin/suntune cdt plan'

# 2. 备份（必须）
su -c '/data/adb/suntune/bin/suntune cdt backup'
# 记下输出的 SHA-256，并把 /data/adb/suntune/cdt-orig.bin 拷到电脑

# 3. 导出到 Download（方便拷走）
su -c '/data/adb/suntune/bin/suntune cdt export'

# 4. 写入（会先检查设备/SoC/电量/SELinux/备份 SHA/CDT 状态）
su -c '/data/adb/suntune/bin/suntune cdt uv --yes'

# 5. 重启
su -c 'reboot'

# 6. 重启后再看状态
su -c '/data/adb/suntune/bin/suntune cdt status'
```

撤销：

```bash
su -c '/data/adb/suntune/bin/suntune cdt restore --yes'
su -c 'reboot'

# 或从导出的镜像还原
su -c '/data/adb/suntune/bin/suntune cdt restore --yes --from-file /sdcard/Download/suntune-cdt-xxx.bin'
```

如果 `cdt uv` 报“设备/电量/备份 SHA 不匹配”，确认无误后可加 `--force`；但分区状态为 `CDT_DISK=corrupt` / `legacy_v6`（或读不到 `CDT_DISK`）时不会被 `--force` 绕过，先把 CDT 还原干净。

### 风险

- CDT 是关键分区。写入前必须有可用的原厂备份，并且知道怎么进 **fastboot / EDL**、手上有对应版本原厂固件。
- 工具会拒绝未知布局、备份不匹配、空间不足的 CDT；写入采用 journal + 回读校验 + 回滚，但它不是变砖保险。
- 降压幅度由固件决定，不是你能填的 mV 数；不同固件/体质结果不同。
- 不要在电量低、OTA 前、没有救砖条件时操作。

`cdt_tool` 来自 [SunTuner](https://github.com/washyda/SunTuner)（Apache-2.0），本仓库只做了独立打包和 CLI 包装。

---

## GPU 降压 / 超频：直接刷 vendor_boot.img

先纠正一个常见误解：**GPU pwrlevel 不在 `boot.img`，也不在 `dtbo.img`，而在 `vendor_boot.img` 的 DTB 里**。LineageOS 官方下载站给 hummer 单独提供：

- `boot.img`
- `dtbo.img`
- `vendor_boot.img` ← GPU pwrlevel 在这里
- `init_boot` / `recovery` / `vbmeta` / `super_empty`

`vendor_boot.img` 里有 13 个 DTB（不同 board/SKU 变体），每个都带 `qcom,gpu-pwrlevels-0..5` 和 `qcom,gpu-freq` / `qcom,level`。`tools/patch-vendor-boot.mjs` 只改这些属性的 4/8 字节值，**不改镜像大小、头、ramdisk、bootconfig、DTB 结构**，所以输出可直接刷。

### 云端生成（推荐）

Actions → **lineage-vendor-boot** → Run workflow：

- `build_date`：留空用最新，或填 `20261204`
- `mode`：`uv` 或 `oc`
- `bins`：`all` 或 `0,1`
- `steps`：UV 降几个 RPMh 档位
- `mhz`：OC 提多少 MHz

工作流会：

1. 从 `download.lineageos.org/api/v2/devices/hummer/builds` 选构建；
2. 下载 `vendor_boot.img` 并校验官方 SHA-256；
3. 改所有匹配 DTB 的 pwrlevel；
4. 校验镜像大小不变、改动字节全部落在 DTB 区；
5. 输出 `vendor_boot-<版本>-<日期>-<mode>.img`、`.sha256`、变更记录、`FLASH.txt`。

默认 `publish_release=true`，会创建 `vb-<日期>-<mode>-<run>` 的 pre-release，镜像作为 Release 资产可直接下载（比 Actions artifact 稳）。

### 刷入

```bash
# 备份当前 vendor_boot
adb shell su -c 'dd if=/dev/block/by-name/vendor_boot of=/sdcard/vendor_boot-stock.img'

# 查槽位
fastboot getvar current-slot

# 刷入（按实际槽位二选一）
fastboot flash vendor_boot_a vendor_boot-24.0-20261204-uv.img
fastboot flash vendor_boot_b vendor_boot-24.0-20261204-uv.img

fastboot reboot
```

救砖：刷回官方 `vendor_boot.img`（下载站原文件）。

### 注意

- `uv` 的 `qcom,level` 是 **RPMh ARC 档位**，不是 mV；降 1 档可能是几十 mV。
- `acd-level` 保持不变，偏保守；仍可能不稳定，必须逐档烤机。
- `oc` 只改最高档频率，level/ACD 不变，属于同电压超频；GMU/时钟是否接受取决于个体。
- vendor_boot 补丁与**具体 LineageOS 构建绑定**；必须选择和当前系统相同的 `build_date`，跨版本刷可能丢 Wi-Fi/相机或不开机。OTA 后必须重新生成。
- LineageOS `vbmeta` 使用 `--flags 3`（关闭 verity/verification），解锁状态通常可直接启动；如果失败，刷回官方 vendor_boot。
- 不改 boot/dtbo/CDT；CPU 降压仍走模块里的 `suntune cdt`。

### 源码模式（可选）

如果你要自己编内核/DTB，仍可只生成 DTS 补丁：

```bash
git clone --depth 1 -b lineage-24.0 \
  https://github.com/LineageOS/android_kernel_oneplus_sm8750-devicetrees.git

node tools/dts-tune.mjs list \
  --file android_kernel_oneplus_sm8750-devicetrees/qcom/graphics/gpu/sun-gpu-pwrlevels.dtsi

node tools/dts-tune.mjs uv --bins all --steps 1 --out sun-uv.dtsi \
  --file android_kernel_oneplus_sm8750-devicetrees/qcom/graphics/gpu/sun-gpu-pwrlevels.dtsi

node tools/dts-tune.mjs oc --bins all --mhz 50 --out sun-oc.dtsi \
  --file android_kernel_oneplus_sm8750-devicetrees/qcom/graphics/gpu/sun-gpu-pwrlevels.dtsi
```

Actions 里的 **dts-patch** 也能直接下载 `.dtsi` / `.patch`。

---

## 为什么不能直接写 mV

以 LineageOS 24 的 SM8750 内核为例：

- CPU 走 `drivers/cpufreq/scmi-cpufreq.c`：`set_target()` 只调用 `perf_ops->freq_set()`，电压由 SCMI 固件在 perf 域内部决定；驱动没有 regulator 电压写路径。
- 另一个 `qcom-cpufreq-hw.c` 从硬件 LUT 读电压，仅在 probe 时建 OPP，之后没有运行时电压接口。
- GPU 走 KGSL：`adreno_build_opp_table()` 用 `dev_pm_opp_add(dev, gpu_freq, 0)` 建 OPP，电压为 0；实际电压由 pwrlevel 的 `qcom,level`（RPMh ARC）决定。
- GPUCC 的 PLL/RCG 是固定表，不支持任意频率。

所以本工具不提供“电压滑块”，只提供真实存在的三条路径：频率/调度、CDT Key 7、DTS pwrlevel。

---

## Profile 行为

| profile | CPU | GPU |
|---|---|---|
| `performance` | `scaling_min_freq = scaling_max_freq = cpuinfo_max_freq`，调速器 `performance`（没有则 `walt`） | `max_pwrlevel=0`、`min_pwrlevel=0`、`gpuclk=最高频` |
| `powersave` | `scaling_min_freq=最低`，`scaling_max_freq≈表内 1/3 处`，调速器 `schedutil`/`walt` | `max_pwrlevel=最低档`、`min_pwrlevel=中间档` |
| `balanced` / `reset` | 恢复首次保存的 governor/min/max | 恢复首次保存的 pwrlevel/pwrscale/devfreq |

首次应用任何 profile 前，会把当前值保存到 `/data/adb/suntune/original.env`。`reset` 只恢复运行时设置，不删除 CDT 备份。

恢复前会校验基线里的内核、设备、SoC 和 CPU policy 数量；OTA/换内核后不一致会拒绝，确认可加 `--force`。`reset --forget` 删除基线文件，下次 profile 会重新采样。

---

## 构建

### GitHub Actions

推送到 `main` 或手动触发 **build**：

- Ubuntu 24.04
- Android SDK + NDK `27.3.13750724`
- 编译 `cdt_tool`、`suntune-stress`（arm64）
- 校验 `sh -n`、`node --check`
- 用真实 `sun-gpu-pwrlevels.dtsi` 跑 DTS 解析/UV/OC smoke test
- 打包 `SunTune-0.3.0.zip` 并上传 artifact
- 打 `v*` tag 时自动发布 Release

### 本地

```bash
export ANDROID_NDK_HOME=$HOME/Android/Sdk/ndk/27.3.13750724
CC=$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin/clang

$CC --target=aarch64-linux-android30 -std=gnu11 -O3 -Wall -Wextra \
  -fPIE -pie -Wl,-z,max-page-size=16384 \
  -o module/bin/cdt_tool native/cdt/cdt_tool.c native/cdt/cdt_fdt.c

$CC --target=aarch64-linux-android30 -std=gnu11 -O3 -Wall -Wextra \
  -pthread -fPIE -pie -Wl,-z,max-page-size=16384 \
  -o module/bin/suntune-stress native/stress/stress.c

chmod +x module/bin/*
(cd module && zip -r9 ../SunTune-0.3.0.zip .)
```

---

## 验证状态

- CI 会编译两个 arm64 二进制，并用真实 LineageOS `sun-gpu-pwrlevels.dtsi` 验证 DTS 工具。
- `cdt_tool selftest` 可在设备上跑 CDT 解析自检：

```bash
su -c '/data/adb/suntune/bin/suntune cdt selftest'
```

- **CDT 写入和 GPU vendor_boot 补丁的稳定性需要在真机上逐项验证**；仓库不会声称“已经在你机器上验证过”。

---

## 目录

```
module/                 Magisk/KernelSU/APatch 模块
  bin/suntune           CLI
  bin/cdt_tool          从 SunTuner 打包的 CDT 编辑器（CI 编译）
  bin/suntune-stress    CPU 烤机（CI 编译）
  webroot/              WebUI
native/cdt/             cdt_tool 源码（Apache-2.0，来自 SunTuner）
native/stress/          CPU 烤机源码
tools/dts-tune.mjs      GPU pwrlevel 分析与 DTS UV/OC 生成器
tools/patch-vendor-boot.mjs  官方 vendor_boot.img 的 pwrlevel 原地补丁
update.json             模块管理器更新清单
.github/workflows/      云端编译 + DTS 补丁 + vendor_boot 镜像
```

---

## 已知限制

- 只面向 **SM8750 / hummer / LineageOS 24**；其他机型不要刷。
- 不编译内核；GPU 改动通过补丁官方 `vendor_boot.img` 实现，不生成 boot/dtbo。
- vendor_boot 补丁与具体 LineageOS 构建绑定，OTA 后必须重新生成。
- CPU 超频没有意义：SCMI 表最高就是 4.32GHz，没有用户态超频接口。
- GPU 超频不保证 GMU 接受新增频率；`pwrlevel` 表和时钟/PLL 是两回事。
- LineageOS OTA 后内核/DTB 可能变化，重新验证后再用。
- 需要 Root；解锁 Bootloader 会清数据并影响保修/部分支付应用。

---

## 致谢

- [SunTuner](https://github.com/washyda/SunTuner)：CDT Key 7 工具与冷启动降压思路（Apache-2.0）。
- [LineageOS](https://github.com/LineageOS) SM8750 内核与设备树。
- [OnePlusAce5Pro-development](https://github.com/OnePlusAce5Pro-development) 设备配置参考。

许可证：Apache-2.0（见 `LICENSE`、`NOTICE`）。
