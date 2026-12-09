/* SPDX-License-Identifier: Apache-2.0 */
"use strict";

const KSU = window.ksu || null;
const BIN_CANDIDATES = [
  "/data/adb/modules/suntune/bin/suntune",
  "/data/adb/modules_update/suntune/bin/suntune",
  "/data/adb/suntune/bin/suntune",
];
let BIN = BIN_CANDIDATES[0];
const $ = (id) => document.getElementById(id);
const logEl = $("log");

function say(text) {
  logEl.textContent = text;
}

async function execRaw(cmd) {
  const r = KSU.exec(cmd);
  return r && typeof r.then === "function" ? await r : r;
}

async function detectBin() {
  if (!KSU) return false;
  for (const p of BIN_CANDIDATES) {
    try {
      const r = await execRaw(`[ -x ${p} ] && echo ${p}`);
      const out = String((r && (r.stdout || r)) || "").trim();
      if (out) {
        BIN = p;
        return true;
      }
    } catch (e) {
      /* try next candidate */
    }
  }
  return false;
}

function resolveCmd(cmd) {
  return String(cmd).replace(/^suntune\b/, BIN);
}

async function exec(cmd) {
  if (!KSU || typeof KSU.exec !== "function") {
    throw new Error("未检测到 KernelSU/APatch WebUI 接口。请在模块管理器中打开，或使用命令行 suntune。");
  }
  const r = await execRaw(resolveCmd(cmd));
  return r;
}

function resultText(r) {
  if (!r) return "";
  if (typeof r === "string") return r;
  return [r.stdout, r.stderr].filter(Boolean).join("\n");
}

async function run(cmd, label) {
  say("> " + (label || cmd));
  try {
    const r = await exec(cmd);
    const text = resultText(r);
    say(text || "(无输出)");
    if (r && typeof r.errno === "number" && r.errno !== 0) {
      say((text || "") + "\n[exit " + r.errno + "]");
    }
    return r;
  } catch (e) {
    say("错误: " + e.message);
    return null;
  }
}

function fmtHz(v) {
  if (v === null || v === undefined || v === "") return "-";
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return "-";
  return (n / 1000000).toFixed(n >= 100000000 ? 0 : 1) + " MHz";
}

function fmtTemp(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return "-";
  return (n / 1000).toFixed(1) + " °C";
}

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"
  }[c]));
}

function renderDevice(d, k, s) {
  $("device").textContent = (d.model || "-") + " / " + (d.device || "-") + (d.slot ? "  " + d.slot : "");
  $("soc").textContent = d.soc || "-";
  $("rom").textContent = d.rom || "-";
  $("kernel").textContent = (k.release || "-") + "  page " + (k.page_size || "?");
  const battery = s.battery === null || s.battery === undefined ? "?" : s.battery + "%";
  const baseline = s.baseline ? "基线已保存" : "基线未保存";
  $("system").textContent = `电量 ${battery} · SELinux ${s.selinux || "?"} · ${baseline}`;
}

function renderCpu(list) {
  if (!Array.isArray(list) || list.length === 0) {
    $("cpu").innerHTML = '<p class="muted">没有 cpufreq policy</p>';
    return;
  }
  const rows = list.map((c) => {
    const cur = Number(c.cur);
    const max = Number(c.max);
    const pct = max > 0 ? Math.round((cur / max) * 100) : 0;
    return `<tr>
      <td>${esc(c.policy)}</td>
      <td>${esc(c.cpus)}</td>
      <td>${esc(c.governor)}</td>
      <td>${fmtHz(c.min)}</td>
      <td>${fmtHz(c.max)}</td>
      <td>${fmtHz(c.cur)} <span class="pill">${pct}%</span></td>
    </tr>`;
  }).join("");
  $("cpu").innerHTML = `<table>
    <thead><tr><th>策略</th><th>核心</th><th>调速器</th><th>最小</th><th>最大</th><th>当前</th></tr></thead>
    <tbody>${rows}</tbody></table>`;
}

function renderGpu(g) {
  if (!g || !g.present) {
    $("gpu").innerHTML = '<p class="muted">未找到 KGSL 节点</p>';
    return;
  }
  const df = g.devfreq || {};
  $("gpu").innerHTML = `
    <table>
      <tbody>
        <tr><th>型号</th><td>${esc(g.model)}</td></tr>
        <tr><th>频率表</th><td>${esc(g.available || "-")}</td></tr>
        <tr><th>当前</th><td>${fmtHz(g.cur)}</td></tr>
        <tr><th>上限</th><td>${fmtHz(g.max_gpuclk)}</td></tr>
        <tr><th>pwrlevel</th><td>min ${esc(g.min_pwrlevel)} / max ${esc(g.max_pwrlevel)} / thermal ${esc(g.thermal_pwrlevel)}</td></tr>
        <tr><th>devfreq</th><td>${esc(df.governor)} · ${fmtHz(df.cur)}</td></tr>
        <tr><th>温度</th><td>${fmtTemp(g.temp)}</td></tr>
        <tr><th>负载</th><td>${esc(g.busy)}%</td></tr>
      </tbody>
    </table>`;
}

function renderThermal(list) {
  if (!Array.isArray(list) || list.length === 0) {
    $("thermal").innerHTML = '<p class="muted">没有 thermal zone</p>';
    return;
  }
  const top = list.slice().sort((a, b) => Number(b.temp) - Number(a.temp)).slice(0, 10);
  const rows = top.map((t) => `<tr><td>${esc(t.type)}</td><td>${fmtTemp(t.temp)}</td></tr>`).join("");
  $("thermal").innerHTML = `<table>
    <thead><tr><th>传感器</th><th>温度</th></tr></thead>
    <tbody>${rows}</tbody></table>`;
}

async function refresh() {
  say("读取中…");
  if (KSU) await detectBin();
  const r = await run("suntune report --json", "读取报告");
  if (!r) return;
  const text = (r.stdout || "").trim();
  if (!text) {
    say("没有收到 JSON。\n" + resultText(r));
    return;
  }
  try {
    const data = JSON.parse(text);
    renderDevice(data.device || {}, data.kernel || {}, data.system || {});
    renderCpu(data.cpu);
    renderGpu(data.gpu);
    renderThermal(data.thermal);
    say("就绪。设备 " + (data.device?.device || "-") + "，内核 " + (data.kernel?.release || "-"));
  } catch (e) {
    say("JSON 解析失败: " + e.message + "\n" + text.slice(0, 2000));
  }
}

document.addEventListener("click", async (ev) => {
  const btn = ev.target.closest("button[data-cmd]");
  if (!btn) return;
  const cmd = btn.getAttribute("data-cmd");
  if (cmd.includes("profile performance")) {
    if (!confirm("performance 会锁最高频并提高发热，仅建议短时测试。继续？")) return;
  }
  if (cmd.includes("cdt uv")) {
    if (!confirm("写入 CDT Platform Key 7 有风险，确认已备份并具备救砖条件？")) return;
  }
  if (cmd.includes("cdt restore")) {
    if (!confirm("确认从备份还原 CDT？")) return;
  }
  btn.disabled = true;
  await run(cmd, btn.textContent);
  btn.disabled = false;
  if (!cmd.includes("stress")) await refresh();
});

$("refresh").addEventListener("click", refresh);
refresh();
