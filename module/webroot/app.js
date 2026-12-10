/* SPDX-License-Identifier: Apache-2.0 */
"use strict";

const KSU = window.ksu || null;
const BIN_CANDIDATES = [
  "/data/adb/modules/suntune/bin/suntune",
  "/data/adb/modules_update/suntune/bin/suntune",
  "/data/adb/suntune/bin/suntune",
];
const CONFIRM_MS = 5000;
const MIN_BUSY_MS = 350;
let BIN = BIN_CANDIDATES[0];
let binResolved = false;
const $ = (id) => document.getElementById(id);
const logEl = $("log");
const statusEl = $("status");
const armed = new WeakMap();

function say(text) {
  if (logEl) logEl.textContent = text;
}

function setStatus(text) {
  if (statusEl) statusEl.textContent = text;
}

function nowShort() {
  const d = new Date();
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}

function normalize(r) {
  if (typeof r === "string") {
    const t = r.trim();
    if (t.startsWith("{") && t.includes('"stdout"')) {
      try {
        return JSON.parse(t);
      } catch (e) {
        return r;
      }
    }
  }
  return r;
}

// SukiSU/KSU WebUI bridges may expose only the last line of stdout.
// Encode the full output as a single base64 line and decode it here.
function decodeOneLine(r) {
  if (typeof r !== "string") return r;
  const t = r.trim();
  if (!t) return "";
  try {
    const bytes = Uint8Array.from(atob(t), (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch (e) {
    return r;
  }
}

async function execRaw(cmd) {
  const wrapped = "(" + cmd + ") 2>&1 | base64 -w0";
  const r = KSU.exec(wrapped);
  return normalize(decodeOneLine(r && typeof r.then === "function" ? await r : r));
}

async function detectBin() {
  if (!KSU) return false;
  if (binResolved) return true;
  for (const p of BIN_CANDIDATES) {
    try {
      const r = await execRaw('[ -x "' + p + '" ] && echo ok');
      const out = String((r && r.stdout !== undefined ? r.stdout : r) || "").trim();
      if (out === "ok") {
        BIN = p;
        binResolved = true;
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
  return execRaw(resolveCmd(cmd));
}

function resultText(r) {
  if (!r) return "";
  if (typeof r === "string") return r;
  return [r.stdout, r.stderr].filter(Boolean).join("\n");
}

async function run(cmd, label) {
  say("> " + (label || cmd));
  try {
    if (KSU && !binResolved && !(await detectBin())) {
      say("找不到 suntune 可执行文件。请确认模块已安装并重启，或在命令行运行 suntune。\n候选路径:\n" + BIN_CANDIDATES.join("\n"));
      return null;
    }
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

// CPU cpufreq sysfs values are in kHz.
function fmtKhz(v) {
  if (v === null || v === undefined || v === "") return "-";
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return "-";
  if (n >= 1000000) return (n / 1000000).toFixed(2) + " GHz";
  if (n >= 1000) return (n / 1000).toFixed(0) + " MHz";
  return Math.round(n) + " kHz";
}

// GPU kgsl/devfreq values are in Hz.
function fmtHz(v) {
  if (v === null || v === undefined || v === "") return "-";
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return "-";
  if (n >= 1000000000) return (n / 1000000000).toFixed(2) + " GHz";
  if (n >= 1000000) return (n / 1000000).toFixed(0) + " MHz";
  return Math.round(n / 1000) + " kHz";
}

function fmtFreqList(v) {
  if (v === null || v === undefined || v === "") return "-";
  const list = String(v)
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > 0);
  if (!list.length) return "-";
  return list.map((n) => (n / 1000000).toFixed(0)).join(" / ") + " MHz";
}

function fmtTemp(v) {
  if (v === null || v === undefined || v === "") return "-";
  const n = Number(v);
  if (!Number.isFinite(n)) return "-";
  return (n / 1000).toFixed(1) + " °C";
}

function fmtVal(v, suffix) {
  if (v === null || v === undefined || v === "") return "-";
  return String(v) + (suffix || "");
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
    const pct = max > 0 && Number.isFinite(cur) ? Math.round((cur / max) * 100) : null;
    const pill = pct === null ? "" : ` <span class="pill">${pct}%</span>`;
    return `<tr>
      <td>${esc(c.policy || "-")}</td>
      <td>${esc(c.cpus || "-")}</td>
      <td>${esc(c.governor || "-")}</td>
      <td>${fmtKhz(c.min)}</td>
      <td>${fmtKhz(c.max)}</td>
      <td>${fmtKhz(c.cur)}${pill}</td>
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
        <tr><th>型号</th><td>${esc(g.model || "-")}</td></tr>
        <tr><th>频率表</th><td>${esc(fmtFreqList(g.available))}</td></tr>
        <tr><th>当前</th><td>${fmtHz(g.cur)}</td></tr>
        <tr><th>上限</th><td>${fmtHz(g.max_gpuclk)}</td></tr>
        <tr><th>pwrlevel</th><td>min ${fmtVal(g.min_pwrlevel)} / max ${fmtVal(g.max_pwrlevel)} / thermal ${fmtVal(g.thermal_pwrlevel)}</td></tr>
        <tr><th>devfreq</th><td>${esc(df.governor || "-")} · ${fmtHz(df.cur)}</td></tr>
        <tr><th>温度</th><td>${fmtTemp(g.temp)}</td></tr>
        <tr><th>负载</th><td>${fmtVal(g.busy, "%")}</td></tr>
      </tbody>
    </table>`;
}

function renderThermal(list) {
  if (!Array.isArray(list) || list.length === 0) {
    $("thermal").innerHTML = '<p class="muted">没有 thermal zone</p>';
    return;
  }
  const top = list.slice().sort((a, b) => Number(b.temp) - Number(a.temp)).slice(0, 10);
  const rows = top.map((t) => `<tr><td>${esc(t.type || "-")}</td><td>${fmtTemp(t.temp)}</td></tr>`).join("");
  $("thermal").innerHTML = `<table>
    <thead><tr><th>传感器</th><th>温度</th></tr></thead>
    <tbody>${rows}</tbody></table>`;
}

const CDT_DISK_LABEL = {
  stock: "原厂 (stock)",
  slt_enabled: "已启用 SLT/ACD",
  empty: "空 (empty)",
  legacy_v6: "legacy v6，需还原",
  corrupt: "损坏 (corrupt)",
};

function renderKeyTable(keys) {
  if (!keys || keys === "none") return "none";
  return String(keys)
    .split(",")
    .filter(Boolean)
    .map((pair) => {
      const [k, v] = pair.split(":");
      return k === "7" ? `${k}=${v} (SLT/ACD)` : `${k}=${v}`;
    })
    .join("　");
}

function renderCdt(c) {
  const box = $("cdt");
  if (!box) return;
  if (!c || !c.present) {
    box.innerHTML = '<p class="muted">没有找到 cdt 分区</p>';
    return;
  }
  const disk = c.disk ? (CDT_DISK_LABEL[c.disk] || c.disk) : "读取失败（需要 root）";
  let key7 = "未读到";
  if (c.key7 === "1") key7 = "1 · 已开启，下次冷启动生效";
  else if (c.key7 === "0") key7 = "0 · 未开启";
  else if (c.key7 === "absent") key7 = "不存在";
  const backup = c.backup_exists
    ? `${c.backup_size} 字节 · ${esc(String(c.backup_sha256 || "").slice(0, 16))}…`
    : "没有备份";
  const platform = c.platform && c.platform !== "none" ? c.platform : "-";
  const layout = c.layout ? `${c.layout} · ${c.layout_check || "-"}` : "-";
  box.innerHTML = `<table>
    <tbody>
      <tr><th>分区状态</th><td>${esc(disk)}</td></tr>
      <tr><th>Platform Key 7</th><td>${esc(key7)}</td></tr>
      <tr><th>平台</th><td>${esc(platform)}</td></tr>
      <tr><th>平台键表</th><td>${esc(renderKeyTable(c.keys))}</td></tr>
      <tr><th>布局</th><td>${esc(layout)}</td></tr>
      <tr><th>原厂备份</th><td>${backup}</td></tr>
    </tbody>
  </table>`;
}

function renderReport(data) {
  renderDevice(data.device || {}, data.kernel || {}, data.system || {});
  renderCpu(data.cpu);
  renderGpu(data.gpu);
  renderThermal(data.thermal);
  renderCdt(data.cdt);
}

async function refresh() {
  if (!KSU || typeof KSU.exec !== "function") {
    setStatus("未检测到 KernelSU/APatch WebUI 接口，请用模块管理器打开或使用命令行");
    return;
  }
  setStatus("读取中…");
  try {
    if (!(await detectBin())) {
      setStatus("找不到 suntune 可执行文件，请重装模块后重启");
      return;
    }
    const r = await exec("suntune report --json");
    const text = String((r && r.stdout !== undefined ? r.stdout : r) || "").trim();
    if (!text) {
      setStatus("没有收到报告");
      say(resultText(r) || "(report --json 无输出)");
      return;
    }
    let data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      setStatus("报告解析失败");
      say("report --json 输出不是合法 JSON:\n" + text.slice(0, 2000));
      return;
    }
    renderReport(data);
    setStatus("已刷新 " + nowShort());
  } catch (e) {
    setStatus("刷新失败: " + e.message);
    say("刷新失败: " + e.message);
  }
}

function needsConfirm(cmd) {
  return (
    cmd.includes("profile performance") ||
    cmd.includes("cdt uv") ||
    cmd.includes("cdt restore") ||
    cmd.includes("suntune reset")
  );
}

function needsRefresh(cmd) {
  return (
    cmd.includes("profile ") ||
    cmd.includes("cdt uv") ||
    cmd.includes("cdt restore") ||
    cmd.includes("suntune reset")
  );
}

function markBusy(btn, text) {
  btn.dataset.idleLabel = btn.dataset.idleLabel || btn.textContent;
  btn.textContent = text;
  btn.disabled = true;
  btn.classList.add("busy");
}

function markIdle(btn) {
  btn.textContent = btn.dataset.idleLabel || btn.textContent;
  delete btn.dataset.idleLabel;
  btn.disabled = false;
  btn.classList.remove("busy");
}

async function finishBusy(started, btn) {
  const left = MIN_BUSY_MS - (Date.now() - started);
  if (left > 0) await new Promise((r) => setTimeout(r, left));
  markIdle(btn);
}

function armConfirm(btn) {
  const rec = armed.get(btn);
  if (rec && Date.now() - rec.at < CONFIRM_MS) {
    armed.delete(btn);
    btn.textContent = rec.label;
    btn.classList.remove("armed");
    return true;
  }
  const label = btn.dataset.label || btn.textContent;
  btn.dataset.label = label;
  armed.set(btn, { at: Date.now(), label });
  btn.textContent = "再点一次确认";
  btn.classList.add("armed");
  setTimeout(() => {
    if (armed.get(btn)) {
      armed.delete(btn);
      btn.textContent = label;
      btn.classList.remove("armed");
    }
  }, CONFIRM_MS);
  return false;
}

document.addEventListener("click", async (ev) => {
  const btn = ev.target.closest("button[data-cmd]");
  if (!btn || btn.disabled) return;
  const cmd = btn.getAttribute("data-cmd");
  if (needsConfirm(cmd) && !armConfirm(btn)) {
    setStatus("危险操作 " + (btn.dataset.label || "") + "：" +
      Math.round(CONFIRM_MS / 1000) + " 秒内再点一次");
    return;
  }
  const label = btn.dataset.label || btn.textContent;
  delete btn.dataset.label;
  const started = Date.now();
  markBusy(btn, "执行中…");
  setStatus("执行中: " + label);
  try {
    await run(cmd, label);
  } finally {
    await finishBusy(started, btn);
  }
  if (cmd.includes("stress")) {
    setStatus("烤机结束，结果见下方输出 · " + nowShort());
  } else {
    setStatus("完成: " + label + " · " + nowShort() + "（结果见输出）");
    if (needsRefresh(cmd)) refresh();
  }
});

const refreshBtn = $("refresh");
refreshBtn.addEventListener("click", async () => {
  const started = Date.now();
  markBusy(refreshBtn, "刷新中…");
  setStatus("读取中…");
  try {
    await refresh();
  } finally {
    await finishBusy(started, refreshBtn);
  }
});

// Do not block the first paint: detectBin()/report --json call KSU.exec
// synchronously, which can delay DOMContentLoaded by several seconds.
requestAnimationFrame(() => setTimeout(refresh, 0));
