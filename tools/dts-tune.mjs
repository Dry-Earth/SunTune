// SPDX-License-Identifier: Apache-2.0
// SunTune DTS helper: inspect and patch Adreno GPU pwrlevels for SM8750.
//
// Runtime KGSL only accepts frequencies that exist in the pwrlevel table, and
// qcom,level is an RPMh ARC level (not a mV value).  This script therefore
// works on the source of truth: the DTS table consumed by the kernel.

import fs from "node:fs";
import path from "node:path";

const DEFAULT_LEVELS = {
  RPMH_REGULATOR_LEVEL_RETENTION: 16,
  RPMH_REGULATOR_LEVEL_MIN_SVS: 48,
  RPMH_REGULATOR_LEVEL_LOW_SVS_D3: 50,
  RPMH_REGULATOR_LEVEL_LOW_SVS_D2: 52,
  RPMH_REGULATOR_LEVEL_LOW_SVS_D1: 56,
  RPMH_REGULATOR_LEVEL_LOW_SVS_D0: 60,
  RPMH_REGULATOR_LEVEL_LOW_SVS: 64,
  RPMH_REGULATOR_LEVEL_LOW_SVS_P1: 72,
  RPMH_REGULATOR_LEVEL_LOW_SVS_L1: 80,
  RPMH_REGULATOR_LEVEL_LOW_SVS_L2: 96,
  RPMH_REGULATOR_LEVEL_SVS: 128,
  RPMH_REGULATOR_LEVEL_SVS_L0: 144,
  RPMH_REGULATOR_LEVEL_SVS_L1: 192,
  RPMH_REGULATOR_LEVEL_SVS_L2: 224,
  RPMH_REGULATOR_LEVEL_NOM: 256,
  RPMH_REGULATOR_LEVEL_NOM_L0: 288,
  RPMH_REGULATOR_LEVEL_NOM_L1: 320,
  RPMH_REGULATOR_LEVEL_NOM_L2: 336,
  RPMH_REGULATOR_LEVEL_TURBO: 384,
  RPMH_REGULATOR_LEVEL_TURBO_L0: 400,
  RPMH_REGULATOR_LEVEL_TURBO_L1: 416,
  RPMH_REGULATOR_LEVEL_TURBO_L2: 432,
  RPMH_REGULATOR_LEVEL_TURBO_L3: 448,
  RPMH_REGULATOR_LEVEL_TURBO_L4: 452,
  RPMH_REGULATOR_LEVEL_TURBO_L5: 456,
  RPMH_REGULATOR_LEVEL_SUPER_TURBO: 464,
  RPMH_REGULATOR_LEVEL_SUPER_TURBO_NO_CPR: 480,
};

function usage() {
  console.log(`SunTune dts-tune

用法:
  node tools/dts-tune.mjs list  [--file <dtsi>]
  node tools/dts-tune.mjs uv    [--file <dtsi>] [--bins all|0,1] [--steps 1] [--out <file>]
  node tools/dts-tune.mjs oc    [--file <dtsi>] [--bins all|0,1] [--mhz 50] [--top] [--out <file>]

说明:
  list  打印每个 speed-bin 的 pwrlevel 表（频率、RPMh level、ACD、bus）。
  uv    把选中 pwrlevel 的 qcom,level 降低 N 个 RPMh 档位；ACD 值保持不变。
        这会让 GPU 在相同频率下使用更低的电压域，属于实验性降压。
  oc    把每个 bin 的最高档 qcom,gpu-freq 提高 N MHz，qcom,level 保持不变。
        属于“同电压超频”，能否稳定取决于 GPU/GMU 个体。

默认文件: qcom/graphics/gpu/sun-gpu-pwrlevels.dtsi
（需要先 clone LineageOS/android_kernel_oneplus_sm8750-devicetrees）
`);
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--file") out.file = argv[++i];
    else if (a === "--out") out.out = argv[++i];
    else if (a === "--bins") out.bins = argv[++i];
    else if (a === "--steps") out.steps = Number(argv[++i]);
    else if (a === "--mhz") out.mhz = Number(argv[++i]);
    else if (a === "--levels") out.levels = argv[++i];
    else if (a === "--top") out.top = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else out._.push(a);
  }
  return out;
}

function skipComment(text, i) {
  if (text[i] === "/" && text[i + 1] === "*") {
    const end = text.indexOf("*/", i + 2);
    return end < 0 ? text.length : end + 2;
  }
  if (text[i] === "/" && text[i + 1] === "/") {
    const end = text.indexOf("\n", i + 2);
    return end < 0 ? text.length : end + 1;
  }
  return i;
}

function matchBrace(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const j = skipComment(text, i);
    if (j !== i) {
      i = j - 1;
      continue;
    }
    if (text[i] === '"') {
      i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === "\\") i++;
        i++;
      }
      continue;
    }
    if (text[i] === "{") depth++;
    else if (text[i] === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  throw new Error("unbalanced braces");
}

function findBlocks(text, regex) {
  const blocks = [];
  const re = new RegExp(regex.source, regex.flags.includes("g") ? regex.flags : regex.flags + "g");
  let m;
  while ((m = re.exec(text))) {
    const open = text.indexOf("{", m.index);
    if (open < 0) break;
    const close = matchBrace(text, open);
    blocks.push({
      name: m[0],
      id: m[1],
      start: m.index,
      open,
      close,
      body: text.slice(open + 1, close),
      full: text.slice(m.index, close + 1),
    });
    re.lastIndex = close + 1;
  }
  return blocks;
}

function prop(body, name) {
  const re = new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*=\\s*<([^>]*)>");
  const m = re.exec(body);
  return m ? m[1].trim() : null;
}

function readLevels(file) {
  if (!file) return { ...DEFAULT_LEVELS };
  const text = fs.readFileSync(file, "utf8");
  const levels = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^#define\s+(RPMH_REGULATOR_LEVEL_\w+)\s+(\d+)/.exec(line.trim());
    if (m) levels[m[1]] = Number(m[2]);
  }
  return Object.keys(levels).length ? levels : { ...DEFAULT_LEVELS };
}

function load(file) {
  const resolved = path.resolve(file);
  if (!fs.existsSync(resolved)) {
    throw new Error(`找不到文件: ${resolved}\n请先 clone LineageOS/android_kernel_oneplus_sm8750-devicetrees，并用 --file 指定。`);
  }
  return { file: resolved, text: fs.readFileSync(resolved, "utf8") };
}

function parseTable(text) {
  const bins = findBlocks(text, /qcom,gpu-pwrlevels-(\d+)\s*\{/);
  for (const bin of bins) {
    bin.levels = findBlocks(bin.body, /qcom,gpu-pwrlevel@(\d+)\s*\{/).map((p) => ({
      ...p,
      freq: Number(prop(p.body, "qcom,gpu-freq")),
      level: prop(p.body, "qcom,level"),
      acd: prop(p.body, "qcom,acd-level"),
      bus: prop(p.body, "qcom,bus-freq"),
      busMin: prop(p.body, "qcom,bus-min"),
      busMax: prop(p.body, "qcom,bus-max"),
      raw: p.body,
    }));
  }
  return bins;
}

function selectedBins(bins, spec) {
  if (!spec || spec === "all") return bins;
  const wanted = new Set(spec.split(",").map((s) => Number(s.trim())));
  return bins.filter((b) => wanted.has(Number(b.id)));
}

function commandList(opts) {
  const { text } = load(opts.file);
  const bins = parseTable(text);
  console.log(`文件: ${path.resolve(opts.file || "qcom/graphics/gpu/sun-gpu-pwrlevels.dtsi")}`);
  for (const bin of bins) {
    console.log(`\nbin ${bin.id}: ${bin.levels.length} 档`);
    console.log("  reg  freq(MHz)  RPMh level            ACD              bus");
    for (const p of bin.levels) {
      console.log(
        `  ${String(p.id).padEnd(3)} ${String((p.freq / 1e6).toFixed(0)).padStart(8)}  ${String(p.level).padEnd(20)} ${String(p.acd).padEnd(16)} ${p.bus ?? "-"}`
      );
    }
  }
}

function replaceLevel(body, oldName, newName) {
  const re = new RegExp(`(qcom,level\\s*=\\s*<)${oldName}(>)`);
  if (!re.test(body)) throw new Error(`找不到 qcom,level = <${oldName}>`);
  return body.replace(re, `$1${newName}$2`);
}

function commandUv(opts) {
  const steps = Number.isFinite(opts.steps) && opts.steps > 0 ? opts.steps : 1;
  const { text, file } = load(opts.file);
  const levels = readLevels(opts.levels);
  const sorted = Object.entries(levels)
    .filter(([name]) => !/RETENTION|MAX/.test(name))
    .sort((a, b) => a[1] - b[1]);
  const bins = selectedBins(parseTable(text), opts.bins).sort((a, b) => b.start - a.start);
  if (!bins.length) throw new Error("没有匹配的 bin");

  let changed = 0;
  let out = text;
  for (const bin of bins) {
    const entries = [...bin.levels].sort((a, b) => b.start - a.start);
    for (const p of entries) {
      if (!p.level) continue;
      const value = levels[p.level];
      if (value === undefined) {
        console.error(`跳过 bin${bin.id} reg${p.id}: 未知 level ${p.level}`);
        continue;
      }
      const below = sorted.filter(([, v]) => v < value && v >= 48);
      const lower = below.at(-steps);
      if (!lower) {
        console.error(`跳过 bin${bin.id} reg${p.id}: ${p.level} 已到最低可用档`);
        continue;
      }
      const start = bin.open + 1 + p.start;
      const end = bin.open + 1 + p.close + 1;
      const oldBlock = out.slice(start, end);
      const newBlock = replaceLevel(oldBlock, p.level, lower[0]);
      out = out.slice(0, start) + newBlock + out.slice(end);
      changed++;
      console.error(`bin${bin.id} reg${p.id} ${(p.freq / 1e6).toFixed(0)}MHz: ${p.level}(${value}) -> ${lower[0]}(${lower[1]})`);
    }
  }
  if (!changed) throw new Error("没有任何改动");
  writeOut(out, opts, file);
  console.error(`\n已修改 ${changed} 个 pwrlevel。ACD 值未改动；请逐档烤机验证稳定性。`);
}

function commandOc(opts) {
  const mhz = Number.isFinite(opts.mhz) && opts.mhz > 0 ? opts.mhz : 50;
  const { text, file } = load(opts.file);
  const bins = selectedBins(parseTable(text), opts.bins);
  if (!bins.length) throw new Error("没有匹配的 bin");

  let out = text;
  let changed = 0;
  for (const bin of [...bins].sort((a, b) => b.start - a.start)) {
    const top = bin.levels[0];
    if (!top || !Number.isFinite(top.freq)) continue;
    const newFreq = top.freq + mhz * 1e6;
    if (newFreq > 1_500_000_000) {
      console.error(`跳过 bin${bin.id}: ${newFreq / 1e6}MHz 超过保守上限 1500MHz`);
      continue;
    }
    const start = bin.open + 1 + top.start;
    const end = bin.open + 1 + top.close + 1;
    const oldBlock = out.slice(start, end);
    const newBlock = oldBlock.replace(/qcom,gpu-freq\s*=\s*<\d+>/, `qcom,gpu-freq = <${newFreq}>`);
    out = out.slice(0, start) + newBlock + out.slice(end);
    changed++;
    console.error(`bin${bin.id} 0: ${(top.freq / 1e6).toFixed(0)} -> ${(newFreq / 1e6).toFixed(0)} MHz (level/ACD 不变)`);
  }
  if (!changed) throw new Error("没有任何改动");
  writeOut(out, opts, file);
  console.error(`\n已修改 ${changed} 个 bin 的最高档。属于同电压超频，必须真机烤机；不保证 GMU 接受该频率。`);
}

function writeOut(text, opts, file) {
  if (opts.out) {
    fs.writeFileSync(path.resolve(opts.out), text);
    console.error(`已写入 ${path.resolve(opts.out)}`);
  } else {
    process.stdout.write(text);
    console.error(`（完整文件已输出到 stdout；原文件 ${file} 未修改）`);
  }
}

try {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || opts._.length === 0) {
    usage();
    process.exit(0);
  }
  if (!opts.file) opts.file = "qcom/graphics/gpu/sun-gpu-pwrlevels.dtsi";
  const cmd = opts._[0];
  if (cmd === "list") commandList(opts);
  else if (cmd === "uv") commandUv(opts);
  else if (cmd === "oc") commandOc(opts);
  else {
    usage();
    process.exit(2);
  }
} catch (e) {
  console.error("错误: " + e.message);
  process.exit(1);
}
