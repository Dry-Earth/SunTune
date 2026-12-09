// SPDX-License-Identifier: Apache-2.0
// SunTune vendor_boot patcher for LineageOS hummer (SM8750).
//
// The Adreno pwrlevel table is compiled into the DTBs inside vendor_boot.img,
// not into boot.img or dtbo.img.  This tool changes only the 32/64-bit property
// values in place, so the image size, header, ramdisk, bootconfig and FDT
// structure stay byte-identical.  That makes the result directly flashable:
//
//   fastboot flash vendor_boot vendor_boot-patched.img

import fs from "node:fs";

const RPMH_LEVELS = [
  ["MIN_SVS", 48],
  ["LOW_SVS_D3", 50],
  ["LOW_SVS_D2", 52],
  ["LOW_SVS_D1", 56],
  ["LOW_SVS_D0", 60],
  ["LOW_SVS", 64],
  ["LOW_SVS_P1", 72],
  ["LOW_SVS_L1", 80],
  ["LOW_SVS_L2", 96],
  ["SVS", 128],
  ["SVS_L0", 144],
  ["SVS_L1", 192],
  ["SVS_L2", 224],
  ["NOM", 256],
  ["NOM_L0", 288],
  ["NOM_L1", 320],
  ["NOM_L2", 336],
  ["TURBO", 384],
  ["TURBO_L0", 400],
  ["TURBO_L1", 416],
  ["TURBO_L2", 432],
  ["TURBO_L3", 448],
  ["TURBO_L4", 452],
  ["TURBO_L5", 456],
  ["SUPER_TURBO", 464],
  ["SUPER_TURBO_NO_CPR", 480],
];

const MAX_OC_HZ = 1_300_000_000;

function align4(n) {
  return (n + 3) & ~3;
}

function readCStr(buf, off) {
  let end = off;
  while (end < buf.length && buf[end] !== 0) end++;
  return buf.subarray(off, end).toString("latin1");
}

function usage() {
  console.log(`SunTune vendor_boot patcher

用法:
  node tools/patch-vendor-boot.mjs inspect --in vendor_boot.img [--verbose]
  node tools/patch-vendor-boot.mjs patch --in vendor_boot.img --out vendor_boot-patched.img
        [--mode uv|oc] [--bins all|0,1] [--steps 1] [--mhz 50]
  node tools/patch-vendor-boot.mjs verify --in vendor_boot.img --out vendor_boot-patched.img

说明:
  inspect  打印 vendor_boot 头、DTB 数量、每个 speed-bin 的 pwrlevel 表。
  patch    uv  : 把选中 bin 的 qcom,level 降低 N 个 RPMh 档位（ACD 不变）。
           oc  : 把选中 bin 的最高档 qcom,gpu-freq 提高 N MHz（level/ACD 不变）。
           只改属性值，不改变镜像大小/布局，输出可直接 fastboot flash vendor_boot。
  verify   逐字节检查补丁图，确认只改了 pwrlevel 的 qcom,level / qcom,gpu-freq
           值，头、ramdisk、bootconfig 和其他 DTB 字节都没有变化。
`);
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--in") out.in = argv[++i];
    else if (a === "--out") out.out = argv[++i];
    else if (a === "--mode") out.mode = argv[++i];
    else if (a === "--bins") out.bins = argv[++i];
    else if (a === "--steps") out.steps = Number(argv[++i]);
    else if (a === "--mhz") out.mhz = Number(argv[++i]);
    else if (a === "--verbose") out.verbose = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else out._.push(a);
  }
  return out;
}

function parseVendorBoot(buf) {
  const magic = buf.subarray(0, 8).toString("latin1");
  if (magic !== "VNDRBOOT") throw new Error(`不是 vendor_boot 镜像 (magic=${magic})`);
  const headerVersion = buf.readUInt32LE(8);
  const pageSize = buf.readUInt32LE(12);
  const vendorRamdiskSize = buf.readUInt32LE(24);
  const dtbSize = buf.readUInt32LE(2100);
  const dtbAddr = buf.readBigUInt64LE(2104);
  const dtbOffset = Math.ceil((pageSize + vendorRamdiskSize) / pageSize) * pageSize;
  if (dtbOffset + dtbSize > buf.length) {
    throw new Error(`DTB 区域越界: off=${dtbOffset} size=${dtbSize} image=${buf.length}`);
  }
  return { headerVersion, pageSize, vendorRamdiskSize, dtbSize, dtbAddr, dtbOffset };
}

function parseFdt(buf, base, index) {
  if (buf.readUInt32BE(base) !== 0xd00dfeed) return null;
  const total = buf.readUInt32BE(base + 4);
  const offStruct = buf.readUInt32BE(base + 8);
  const offStrings = buf.readUInt32BE(base + 12);
  const sizeStrings = buf.readUInt32BE(base + 32);
  const strings = buf.subarray(base + offStrings, base + offStrings + sizeStrings);
  const props = [];
  const stack = [];
  let p = base + offStruct;
  while (p < base + total) {
    const token = buf.readUInt32BE(p);
    p += 4;
    if (token === 1) {
      const name = readCStr(buf, p);
      p += align4(name.length + 1);
      stack.push(name);
    } else if (token === 2) {
      stack.pop();
    } else if (token === 3) {
      const len = buf.readUInt32BE(p);
      p += 4;
      const nameoff = buf.readUInt32BE(p);
      p += 4;
      const name = readCStr(strings, nameoff);
      const valueOff = p;
      p += align4(len);
      props.push({ path: stack.join("/"), name, valueOff, len });
    } else if (token === 4) {
      // FDT_NOP
    } else if (token === 9) {
      break;
    } else {
      throw new Error(`未知 FDT token 0x${token.toString(16)} @ ${p - 4}`);
    }
  }
  return { index, base, total, props };
}

function listDtbs(buf, vb) {
  const out = [];
  let p = vb.dtbOffset;
  const end = vb.dtbOffset + vb.dtbSize;
  let i = 0;
  while (p + 8 <= end) {
    if (buf.readUInt32BE(p) !== 0xd00dfeed) {
      // Padding between DTBs (should not happen, but tolerate zeros).
      if (buf.readUInt32BE(p) === 0) break;
      throw new Error(`DTB ${i} 没有 FDT magic @ ${p}`);
    }
    const total = buf.readUInt32BE(p + 4);
    if (p + total > end) throw new Error(`DTB ${i} 越界`);
    const fdt = parseFdt(buf, p, i);
    if (fdt) out.push(fdt);
    p += total;
    i++;
  }
  return out;
}

function prop(fdt, path, name) {
  return fdt.props.find((x) => x.path === path && x.name === name);
}

function readInt(buf, p) {
  if (p.len === 4) return { value: buf.readUInt32BE(p.valueOff), wide: false };
  if (p.len === 8) return { value: Number(buf.readBigUInt64BE(p.valueOff)), wide: true };
  throw new Error(`属性 ${p.path}/${p.name} 长度 ${p.len} 不支持`);
}

function writeInt(buf, p, value) {
  if (p.len === 4) buf.writeUInt32BE(value >>> 0, p.valueOff);
  else if (p.len === 8) buf.writeBigUInt64BE(BigInt(value), p.valueOff);
  else throw new Error(`属性 ${p.path}/${p.name} 长度 ${p.len} 不支持`);
}

function levelName(value) {
  const hit = RPMH_LEVELS.find(([, v]) => v === value);
  return hit ? hit[0] : `0x${value.toString(16)}`;
}

function pwrNodes(fdt) {
  const nodes = new Map();
  for (const p of fdt.props) {
    const m = /^(.*)\/(qcom,gpu-pwrlevels-(\d+))\/qcom,gpu-pwrlevel@(\d+)$/.exec(p.path);
    if (!m) continue;
    const key = `${m[2]}/qcom,gpu-pwrlevel@${m[4]}`;
    if (!nodes.has(key)) {
      nodes.set(key, {
        bin: Number(m[3]),
        reg: Number(m[4]),
        path: p.path,
      });
    }
  }
  return [...nodes.values()].sort((a, b) => a.bin - b.bin || a.reg - b.reg);
}

function inspect(opts) {
  const buf = fs.readFileSync(opts.in);
  const vb = parseVendorBoot(buf);
  const dtbs = listDtbs(buf, vb);
  console.log(`image: ${opts.in}`);
  console.log(`size: ${buf.length}`);
  console.log(`vendor_boot: header v${vb.headerVersion} page ${vb.pageSize}`);
  console.log(`vendor_ramdisk: ${vb.vendorRamdiskSize} bytes`);
  console.log(`dtb_offset: ${vb.dtbOffset}  dtb_size: ${vb.dtbSize}  dtbs: ${dtbs.length}`);
  for (const fdt of dtbs) {
    const nodes = pwrNodes(fdt);
    if (!nodes.length) continue;
    const bins = new Map();
    for (const n of nodes) {
      if (!bins.has(n.bin)) bins.set(n.bin, []);
      bins.get(n.bin).push(n);
    }
    console.log(`\nDTB ${fdt.index} @ ${fdt.base} size ${fdt.total}`);
    for (const [bin, list] of [...bins.entries()].sort((a, b) => a[0] - b[0])) {
      list.sort((a, b) => a.reg - b.reg);
      const top = list[0];
      const fp = prop(fdt, top.path, "qcom,gpu-freq");
      const lp = prop(fdt, top.path, "qcom,level");
      const topFreq = fp ? readInt(buf, fp).value : 0;
      const topLevel = lp ? readInt(buf, lp).value : 0;
      console.log(`  bin ${bin}: ${list.length} levels, top ${(topFreq / 1e6).toFixed(0)} MHz level ${topLevel} (${levelName(topLevel)})`);
      if (opts.verbose) {
        for (const n of list) {
          const f = prop(fdt, n.path, "qcom,gpu-freq");
          const l = prop(fdt, n.path, "qcom,level");
          const a = prop(fdt, n.path, "qcom,acd-level");
          const fv = f ? readInt(buf, f).value : 0;
          const lv = l ? readInt(buf, l).value : 0;
          const av = a ? readInt(buf, a).value : null;
          console.log(`    reg${n.reg}: ${(fv / 1e6).toFixed(0)} MHz level ${lv} (${levelName(lv)}) acd ${av === null ? "-" : "0x" + av.toString(16)}`);
        }
      }
    }
  }
  return { vb, dtbs };
}

function selectedBins(spec) {
  if (!spec || spec === "all") return null;
  return new Set(spec.split(",").map((s) => Number(s.trim())));
}

function patch(opts) {
  const mode = opts.mode || "uv";
  if (mode !== "uv" && mode !== "oc") throw new Error("--mode 必须是 uv 或 oc");
  const steps = Number.isFinite(opts.steps) && opts.steps > 0 ? opts.steps : 1;
  const mhz = Number.isFinite(opts.mhz) && opts.mhz > 0 ? opts.mhz : 50;
  const buf = fs.readFileSync(opts.in);
  const vb = parseVendorBoot(buf);
  const dtbs = listDtbs(buf, vb);
  const bins = selectedBins(opts.bins);
  const changes = [];
  let touchedDtbs = 0;

  for (const fdt of dtbs) {
    const nodes = pwrNodes(fdt);
    if (!nodes.length) continue;
    let touched = 0;
    for (const n of nodes) {
      if (bins && !bins.has(n.bin)) continue;
      const fp = prop(fdt, n.path, "qcom,gpu-freq");
      const lp = prop(fdt, n.path, "qcom,level");
      if (!fp || !lp) continue;
      if (mode === "uv") {
        const cur = readInt(buf, lp).value;
        if (!RPMH_LEVELS.some(([, v]) => v === cur)) {
          console.error(`跳过 DTB ${fdt.index} bin ${n.bin} reg ${n.reg}: 未知 qcom,level=${cur}`);
          continue;
        }
        const below = RPMH_LEVELS.filter(([, v]) => v < cur && v >= 48);
        const target = below[below.length - steps];
        if (!target) continue;
        writeInt(buf, lp, target[1]);
        changes.push({
          dtb: fdt.index,
          bin: n.bin,
          reg: n.reg,
          freq: readInt(buf, fp).value,
          field: "level",
          from: `${cur} (${levelName(cur)})`,
          to: `${target[1]} (${target[0]})`,
        });
        touched++;
      } else if (n.reg === 0) {
        const cur = readInt(buf, fp).value;
        let next = cur + mhz * 1e6;
        if (next > MAX_OC_HZ) {
          next = MAX_OC_HZ;
          if (next <= cur) {
            console.error(`跳过 DTB ${fdt.index} bin ${n.bin}: 当前 ${(cur / 1e6).toFixed(0)}MHz 已达 OC 上限`);
            continue;
          }
          console.error(`DTB ${fdt.index} bin ${n.bin}: 请求超过上限，截断到 ${(MAX_OC_HZ / 1e6).toFixed(0)}MHz`);
        }
        writeInt(buf, fp, next);
        changes.push({
          dtb: fdt.index,
          bin: n.bin,
          reg: n.reg,
          freq: cur,
          field: "freq",
          from: `${(cur / 1e6).toFixed(0)} MHz`,
          to: `${(next / 1e6).toFixed(0)} MHz`,
        });
        touched++;
      }
    }
    if (touched) touchedDtbs++;
  }

  if (!changes.length) throw new Error("没有匹配到可修改的 pwrlevel");
  if (!opts.out) throw new Error("patch 需要 --out");
  fs.writeFileSync(opts.out, buf);

  const lines = [];
  lines.push(`mode: ${mode}`);
  lines.push(`input: ${opts.in}`);
  lines.push(`output: ${opts.out}`);
  lines.push(`size: ${buf.length} (unchanged)`);
  lines.push(`dtbs: ${dtbs.length}, touched: ${touchedDtbs}, changes: ${changes.length}`);
  for (const c of changes) {
    lines.push(`DTB ${c.dtb} bin ${c.bin} reg ${c.reg} ${(c.freq / 1e6).toFixed(0)}MHz: ${c.field} ${c.from} -> ${c.to}`);
  }
  fs.writeFileSync(opts.out + ".changes.txt", lines.join("\n") + "\n");
  console.log(lines.join("\n"));
  console.error(`\n已写入 ${opts.out}（大小/布局未变）`);
  console.error(`变更记录: ${opts.out}.changes.txt`);
}

function verify(opts) {
  if (!opts.out) throw new Error("verify 需要 --out");
  const a = fs.readFileSync(opts.in);
  const b = fs.readFileSync(opts.out);
  if (a.length !== b.length) throw new Error(`大小不同: ${a.length} vs ${b.length}`);
  const va = parseVendorBoot(a);
  const vb = parseVendorBoot(b);
  if (va.dtbOffset !== vb.dtbOffset || va.dtbSize !== vb.dtbSize) {
    throw new Error("vendor_boot 头/DTB 区域发生变化");
  }
  const da = listDtbs(a, va);
  const db = listDtbs(b, vb);
  if (da.length !== db.length) throw new Error(`DTB 数量不同: ${da.length} vs ${db.length}`);

  // Anything outside the DTB section must be byte-identical.
  for (let off = 0; off < a.length; off++) {
    if (a[off] === b[off]) continue;
    if (off >= va.dtbOffset && off < va.dtbOffset + va.dtbSize) continue;
    throw new Error(`DTB 区域外字节变化 @ ${off}`);
  }

  let changed = 0;
  let allowedRanges = 0;
  for (let i = 0; i < da.length; i++) {
    const fa = da[i];
    const fb = db[i];
    if (fa.base !== fb.base || fa.total !== fb.total) {
      throw new Error(`DTB ${i} 位置/大小变化`);
    }
    const ranges = [];
    for (const n of pwrNodes(fa)) {
      for (const name of ["qcom,level", "qcom,gpu-freq"]) {
        const p = prop(fa, n.path, name);
        if (p) ranges.push([p.valueOff, p.valueOff + p.len]);
      }
    }
    for (let off = fa.base; off < fa.base + fa.total; off++) {
      if (a[off] === b[off]) continue;
      if (!ranges.some(([s, e]) => off >= s && off < e)) {
        throw new Error(`DTB ${i} 的非 pwrlevel 字节变化 @ ${off}`);
      }
      changed++;
    }
    allowedRanges += ranges.length;
  }

  if (changed === 0) {
    console.log("verify: 没有差异（镜像完全相同）");
    return;
  }
  console.log(`verify OK: size=${a.length}, dtbs=${da.length}, allowed_ranges=${allowedRanges}, changed_bytes=${changed}`);
}

try {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || opts._.length === 0) {
    usage();
    process.exit(0);
  }
  if (!opts.in) throw new Error("缺少 --in");
  const cmd = opts._[0];
  if (cmd === "inspect") inspect(opts);
  else if (cmd === "patch") patch(opts);
  else if (cmd === "verify") verify(opts);
  else {
    usage();
    process.exit(2);
  }
} catch (e) {
  console.error("错误: " + e.message);
  process.exit(1);
}
