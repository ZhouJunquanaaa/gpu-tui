#!/usr/bin/env node
"use strict";

const { execFileSync } = require("node:child_process");
const os = require("node:os");
const path = require("node:path");

const pkg = require(path.join(__dirname, "..", "package.json"));

const NL = String.fromCharCode(10);
const CR = String.fromCharCode(13);
const TAB = String.fromCharCode(9);
const ESC = String.fromCharCode(27);
const RESET = ESC + "[0m";
const BOLD = ESC + "[1m";
const TAU = Math.PI * 2;
const BRAILLE_BITS = [[0x01, 0x02, 0x04, 0x40], [0x08, 0x10, 0x20, 0x80]];

const C_LABEL = 245;
const C_GROOVE = 238;
const C_GREEN = 42;
const C_YELLOW = 220;
const C_ORANGE = 208;
const C_RED = 196;
const C_CYAN = 45;
const ACCENTS = [45, 213, 84, 220, 39, 207, 46, 219, 51, 201, 118, 226];
const BASIC = {
  42: "32",
  45: "36",
  46: "32",
  51: "36",
  84: "32",
  118: "32",
  196: "31",
  201: "35",
  207: "35",
  208: "33",
  213: "35",
  219: "35",
  220: "33",
  226: "33",
  238: "90",
  240: "90",
  245: "90",
  252: "37",
};

class SnapshotError extends Error {}

function linesOf(text) {
  const out = [];
  for (const raw of String(text).split(NL)) {
    out.push(raw.endsWith(CR) ? raw.slice(0, -1) : raw);
  }
  return out;
}

function splitFields(line, count) {
  const parts = [];
  let start = 0;
  for (let i = 0; i < count - 1; i++) {
    const index = line.indexOf(",", start);
    if (index < 0) return null;
    parts.push(line.slice(start, index).trim());
    start = index + 1;
  }
  parts.push(line.slice(start).trim());
  return parts;
}

function num(text) {
  const value = String(text).trim();
  if (!value || value.toUpperCase().startsWith("N/A")) return null;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function intOf(text) {
  const value = num(text);
  return value === null ? null : Math.trunc(value);
}

function splitWhitespace(line) {
  const parts = [];
  let current = "";
  for (const ch of line.trim()) {
    if (ch === " " || ch === TAB) {
      if (current) {
        parts.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current) parts.push(current);
  return parts;
}

function parsePs(text, info) {
  for (const raw of linesOf(text)) {
    const bits = splitWhitespace(raw);
    if (bits.length < 3) continue;
    const pid = Number.parseInt(bits[0], 10);
    if (Number.isNaN(pid)) continue;
    info.set(pid, [bits[1], intOf(bits[2])]);
  }
}

function runSmi(args) {
  try {
    return execFileSync("nvidia-smi", args, {
      encoding: "utf8",
      timeout: 6000,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    if (err && err.code === "ENOENT") {
      throw new SnapshotError("nvidia-smi not found. Please make sure the NVIDIA driver is installed.");
    }
    if (err && err.code === "ETIMEDOUT") {
      throw new SnapshotError("nvidia-smi timed out.");
    }
    const stderr = err && err.stderr ? String(err.stderr).trim() : "";
    const stdout = err && err.stdout ? String(err.stdout).trim() : "";
    const message = stderr || stdout;
    const first = message ? linesOf(message)[0] : "";
    const status = err && err.status !== undefined && err.status !== null ? err.status : "unknown";
    throw new SnapshotError(first || "nvidia-smi exited with code " + status);
  }
}

function fetchGpus() {
  const full = "index,uuid,name,memory.used,memory.total,utilization.gpu,temperature.gpu,power.draw,power.limit,fan.speed";
  const basic = "index,uuid,name,memory.used,memory.total,utilization.gpu,temperature.gpu";
  let out;
  let fields;
  try {
    out = runSmi(["--query-gpu=" + full, "--format=csv,noheader,nounits"]);
    fields = 10;
  } catch (err) {
    out = runSmi(["--query-gpu=" + basic, "--format=csv,noheader,nounits"]);
    fields = 7;
  }
  const gpus = [];
  for (const line of linesOf(out)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = splitFields(trimmed, fields);
    if (!parts) continue;
    const index = intOf(parts[0]);
    if (index === null) continue;
    const gpu = {
      index,
      uuid: parts[1],
      name: parts[2],
      memUsed: intOf(parts[3]) || 0,
      memTotal: intOf(parts[4]) || 0,
      util: intOf(parts[5]) || 0,
      temp: intOf(parts[6]),
      power: null,
      powerLimit: null,
      fan: null,
    };
    if (fields === 10) {
      gpu.power = num(parts[7]);
      gpu.powerLimit = num(parts[8]);
      gpu.fan = intOf(parts[9]);
    }
    gpus.push(gpu);
  }
  return gpus;
}

function fetchProcs(uuidMap) {
  const out = runSmi([
    "--query-compute-apps=pid,gpu_uuid,used_memory,process_name",
    "--format=csv,noheader,nounits",
  ]);
  const procs = [];
  for (const line of linesOf(out)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = splitFields(trimmed, 4);
    if (!parts) continue;
    const pid = intOf(parts[0]);
    if (pid === null) continue;
    procs.push({
      pid,
      gpuIndex: uuidMap.has(parts[1]) ? uuidMap.get(parts[1]) : null,
      usedMib: intOf(parts[2]),
      command: parts[3],
      user: "?",
      runtime: null,
    });
  }
  if (procs.length) {
    const pidList = procs.map((proc) => String(proc.pid)).join(",");
    const info = new Map();
    try {
      const psOut = execFileSync("ps", ["-o", "pid=,user=,etimes=", "-p", pidList], {
        encoding: "utf8",
        timeout: 5000,
        stdio: ["ignore", "pipe", "pipe"],
      });
      parsePs(psOut, info);
    } catch (err) {
      const stdout = err && err.stdout ? String(err.stdout) : "";
      if (stdout) parsePs(stdout, info);
    }
    for (const proc of procs) {
      const found = info.get(proc.pid);
      if (found) {
        proc.user = found[0];
        proc.runtime = found[1];
      }
    }
  }
  procs.sort((a, b) => {
    const aNull = a.gpuIndex === null;
    const bNull = b.gpuIndex === null;
    if (aNull !== bNull) return aNull ? 1 : -1;
    if ((a.gpuIndex || 0) !== (b.gpuIndex || 0)) return (a.gpuIndex || 0) - (b.gpuIndex || 0);
    return (b.usedMib || 0) - (a.usedMib || 0);
  });
  return procs;
}

function fetchSnapshot() {
  const gpus = fetchGpus();
  const uuidMap = new Map(gpus.map((gpu) => [gpu.uuid, gpu.index]));
  const procs = gpus.length ? fetchProcs(uuidMap) : [];
  return { gpus, procs, takenAt: new Date() };
}

class Painter {
  constructor(enabled, colors256) {
    this.enabled = enabled;
    this.colors256 = colors256;
  }

  seq(code) {
    if (this.colors256) return ESC + "[38;5;" + code + "m";
    return ESC + "[" + (BASIC[code] || "37") + "m";
  }

  paint(text, code, bold) {
    if (!this.enabled) return text;
    let prefix = bold ? BOLD : "";
    if (code !== undefined && code !== null) prefix += this.seq(code);
    if (!prefix) return text;
    return prefix + text + RESET;
  }

  cellsLine(cells, codes) {
    if (!this.enabled) return cells.join("");
    const out = [];
    let prev = null;
    for (let i = 0; i < cells.length; i++) {
      if (codes[i] !== prev) {
        out.push(this.seq(codes[i]));
        prev = codes[i];
      }
      out.push(cells[i]);
    }
    out.push(RESET);
    return out.join("");
  }
}

function charWidth(codePoint) {
  if (
    (codePoint >= 0x0300 && codePoint <= 0x036f) ||
    (codePoint >= 0x1ab0 && codePoint <= 0x1aff) ||
    (codePoint >= 0x20d0 && codePoint <= 0x20ff)
  ) {
    return 0;
  }
  if (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe4f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x1f300 && codePoint <= 0x1f64f) ||
    (codePoint >= 0x1f900 && codePoint <= 0x1f9ff) ||
    (codePoint >= 0x20000 && codePoint <= 0x3fffd)
  ) {
    return 2;
  }
  return 1;
}

function dwidth(text) {
  let total = 0;
  for (const ch of text) total += charWidth(ch.codePointAt(0));
  return total;
}

function clip(text, width) {
  if (width <= 0) return "";
  if (dwidth(text) <= width) return text;
  let out = "";
  let used = 0;
  for (const ch of text) {
    const step = charWidth(ch.codePointAt(0));
    if (used + step > width - 1) break;
    out += ch;
    used += step;
  }
  return out + "…";
}

function memColor(frac) {
  if (frac >= 0.9) return C_RED;
  if (frac >= 0.8) return C_ORANGE;
  if (frac >= 0.6) return C_YELLOW;
  return C_GREEN;
}

function utilColor(percent) {
  if (percent >= 90) return C_RED;
  if (percent >= 70) return C_ORANGE;
  if (percent >= 30) return C_YELLOW;
  return C_GREEN;
}

function ringGrid(ringChars, frac, fillCode, grooveCode) {
  ringChars = Math.max(8, ringChars);
  const dotsW = ringChars * 2;
  const rows = Math.floor(ringChars / 2);
  const dotsH = rows * 4;
  const cx = (dotsW - 1) / 2;
  const cy = (dotsH - 1) / 2;
  const radius = Math.min(dotsW, dotsH) / 2 - 0.5;
  const thickness = Math.max(3, Math.round(radius * 0.21));
  const inner = Math.max(0, radius - thickness);
  const limit = TAU * Math.min(1, Math.max(0, frac));
  const grid = Array.from({ length: rows }, () => new Array(ringChars).fill(" "));
  const colors = Array.from({ length: rows }, () => new Array(ringChars).fill(grooveCode));
  const masks = Array.from({ length: rows }, () => new Array(ringChars).fill(0));
  const sparse = Array.from({ length: rows }, () => new Array(ringChars).fill(0));
  const ringCount = Array.from({ length: rows }, () => new Array(ringChars).fill(0));
  const fillCount = Array.from({ length: rows }, () => new Array(ringChars).fill(0));
  for (let y = 0; y < dotsH; y++) {
    for (let x = 0; x < dotsW; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);
      if (dist < inner || dist > radius) continue;
      const col = Math.floor(x / 2);
      const row = Math.floor(y / 4);
      const bit = BRAILLE_BITS[x % 2][y % 4];
      masks[row][col] |= bit;
      if ((x + y) % 2 === 0) sparse[row][col] |= bit;
      ringCount[row][col]++;
      let angle = Math.atan2(dx, -dy) % TAU;
      if (angle < 0) angle += TAU;
      if (limit > 0 && angle < limit) fillCount[row][col]++;
    }
  }
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < ringChars; col++) {
      if (ringCount[row][col] === 0) continue;
      if (fillCount[row][col] * 2 >= ringCount[row][col]) {
        grid[row][col] = String.fromCharCode(0x2800 + masks[row][col]);
        colors[row][col] = fillCode;
      } else {
        grid[row][col] = String.fromCharCode(0x2800 + sparse[row][col]);
        colors[row][col] = grooveCode;
      }
    }
  }
  return { grid, colors };
}

function overlayCenter(grid, colors, lines) {
  const rows = grid.length;
  const start = Math.floor((rows - lines.length) / 2);
  for (let offset = 0; offset < lines.length; offset++) {
    const row = start + offset;
    if (row < 0 || row >= rows) continue;
    const text = lines[offset][0];
    const code = lines[offset][1];
    const col = Math.floor((grid[row].length - text.length) / 2);
    for (let index = 0; index < text.length; index++) {
      const target = col + index;
      if (target < 0 || target >= grid[row].length) continue;
      grid[row][target] = text[index];
      colors[row][target] = code;
    }
  }
}

function shortName(name) {
  let short = name;
  for (const prefix of ["NVIDIA ", "GeForce ", "Quadro ", "Tesla "]) {
    if (short.startsWith(prefix)) short = short.slice(prefix.length);
  }
  return short;
}

function fmtMemLine(gpu, avail) {
  const total = gpu.memTotal || 0;
  const used = gpu.memUsed || 0;
  const pct = total ? Math.round((used * 100) / total) : 0;
  const usedG = used / 1024;
  const totalG = total / 1024;
  const p1 = totalG.toFixed(1);
  const p0 = String(Math.round(totalG));
  const styles = [
    ["MEM " + p1 + "/" + p1 + " GiB · 100%", "MEM " + usedG.toFixed(1) + "/" + totalG.toFixed(1) + " GiB · " + pct + "%"],
    ["MEM " + p1 + "/" + p1 + "G · 100%", "MEM " + usedG.toFixed(1) + "/" + totalG.toFixed(1) + "G · " + pct + "%"],
    ["MEM " + p0 + "/" + p0 + "G · 100%", "MEM " + Math.round(usedG) + "/" + p0 + "G · " + pct + "%"],
    ["MEM " + p0 + "/" + p0 + "G 100%", "MEM " + Math.round(usedG) + "/" + p0 + "G " + pct + "%"],
    [p0 + "/" + p0 + "G 100%", Math.round(usedG) + "/" + p0 + "G " + pct + "%"],
    ["100%", pct + "%"],
  ];
  for (const style of styles) {
    if (style[0].length <= avail) return style[1];
  }
  return (pct + "%").slice(0, Math.max(1, avail));
}

function fmtMetaLine(gpu, avail) {
  const parts = [];
  const probes = [];
  if (gpu.temp !== null && gpu.temp !== undefined) {
    parts.push(gpu.temp + "°C");
    probes.push("999°C");
  }
  if (gpu.power !== null && gpu.power !== undefined) {
    parts.push(Math.round(gpu.power) + "W");
    probes.push("9999W");
  }
  if (gpu.fan !== null && gpu.fan !== undefined) {
    parts.push("F" + gpu.fan + "%");
    probes.push("F100%");
  }
  if (!parts.length) return "—";
  for (const count of [3, 2, 1]) {
    const probe = probes.slice(0, count).join(" · ");
    if (probe.length <= avail) return parts.slice(0, count).join(" · ");
  }
  return parts[0].slice(0, avail);
}

function buildCard(gpu, accent, ringChars, cardW, painter) {
  const total = gpu.memTotal || 1;
  const used = gpu.memUsed === null || gpu.memUsed === undefined ? 0 : gpu.memUsed;
  const frac = Math.min(1, Math.max(0, used / total));
  const fill = memColor(frac);
  const rows = Math.floor(ringChars / 2);
  const ring = ringGrid(ringChars, frac, fill, C_GROOVE);
  const util = gpu.util === null || gpu.util === undefined ? 0 : gpu.util;
  const value = util + "%";
  if (ringChars >= 12) {
    overlayCenter(ring.grid, ring.colors, [["UTIL", C_LABEL], [value, utilColor(util)]]);
  } else {
    overlayCenter(ring.grid, ring.colors, [[value, utilColor(util)]]);
  }
  const name = shortName(gpu.name);
  let title = "GPU " + gpu.index + " · " + name;
  const avail = cardW - 2;
  if (title.length > avail) title = title.slice(0, avail);
  const lines = ["  " + painter.paint(title, accent, true) + " ".repeat(avail - title.length)];
  for (let row = 0; row < rows; row++) {
    lines.push("  " + painter.cellsLine(ring.grid[row], ring.colors[row]) + "  ");
  }
  const memText = fmtMemLine(gpu, avail);
  lines.push("  " + painter.paint(memText, fill) + " ".repeat(avail - memText.length));
  const metaText = fmtMetaLine(gpu, avail);
  lines.push("  " + painter.paint(metaText, C_LABEL) + " ".repeat(avail - metaText.length));
  return lines;
}

function chooseLayout(nGpus, nProcs, width, height) {
  const gap = 2;
  const minCard = 16;
  const perRow = Math.min(nGpus, Math.max(1, Math.floor((width + gap) / (minCard + gap))));
  const baseCard = Math.max(minCard, Math.min(30, Math.floor((width - (perRow - 1) * gap) / perRow)));
  const ringCap = Math.max(10, Math.min(24, Math.floor((baseCard - 4) / 2) * 2));
  let fallback = null;
  let tinyFallback = null;
  for (let ring = ringCap; ring >= 10; ring -= 2) {
    const cardW = ring + 4;
    const cols = Math.min(nGpus, Math.max(1, Math.floor((width + gap) / (cardW + gap))));
    const cardRows = Math.ceil(nGpus / cols);
    const cardH = ring / 2 + 3;
    const fixed = 6 + cardRows * cardH + (cardRows - 1);
    const avail = height - fixed;
    const need = nProcs || 1;
    if (avail >= need) return { ring, cols, cardW, shown: nProcs, overflow: 0 };
    if (avail >= 1 && nProcs > 0) {
      const shown = avail >= 2 ? avail - 1 : 0;
      const candidate = { ring, cols, cardW, shown, overflow: nProcs - shown };
      if (ring >= 14) {
        if (!fallback || candidate.shown > fallback.shown) fallback = candidate;
      } else if (!tinyFallback || candidate.shown > tinyFallback.shown) {
        tinyFallback = candidate;
      }
    }
  }
  if (fallback) return fallback;
  if (tinyFallback) return tinyFallback;
  const ring = 10;
  const cardW = ring + 4;
  const cols = Math.min(nGpus, Math.max(1, Math.floor((width + gap) / (cardW + gap))));
  const cardRows = Math.ceil(nGpus / cols);
  const cardH = ring / 2 + 3;
  const avail = Math.max(0, height - (6 + cardRows * cardH + (cardRows - 1)));
  const shown = nProcs ? Math.max(0, avail - 1) : 0;
  return { ring, cols, cardW, shown, overflow: Math.max(0, nProcs - shown) };
}

function columnLayout(width) {
  const gpuW = 6;
  const pidW = 8;
  let memW = 9;
  let userW = 10;
  let rtW = 10;
  function total(hasRt, hasMem, hasUser) {
    let value = 2 + gpuW + 1 + pidW + 1 + hasUser + 1;
    if (hasMem) value += hasMem + 1;
    if (hasRt) value += hasRt + 1;
    return value;
  }
  if (width - total(rtW, memW, userW) < 12) rtW = 0;
  if (width - total(rtW, memW, userW) < 12) memW = 0;
  if (width - total(rtW, memW, userW) < 12) userW = 6;
  const procW = Math.max(8, width - total(rtW, memW, userW));
  return { gpuW, pidW, userW, memW, rtW, procW };
}

function fmtProcMem(mib) {
  if (mib === null || mib === undefined) return "?";
  if (mib >= 100000) return Math.round(mib / 1024) + "G";
  return mib + " MiB";
}

function fmtDuration(seconds) {
  if (seconds === null || seconds === undefined) return "-";
  let total = Math.trunc(seconds);
  const days = Math.floor(total / 86400);
  total -= days * 86400;
  const hours = Math.floor(total / 3600);
  total -= hours * 3600;
  const minutes = Math.floor(total / 60);
  const secs = total - minutes * 60;
  if (days) return days + "d" + String(hours).padStart(2, "0") + "h";
  if (hours) return hours + "h" + String(minutes).padStart(2, "0") + "m";
  if (minutes) return minutes + "m" + String(secs).padStart(2, "0") + "s";
  return secs + "s";
}

function procLine(proc, cols, painter) {
  const gpuW = cols.gpuW;
  const pidW = cols.pidW;
  const userW = cols.userW;
  const memW = cols.memW;
  const rtW = cols.rtW;
  const procW = cols.procW;
  let gpuText;
  let gpuCode;
  if (proc.gpuIndex === null || proc.gpuIndex === undefined) {
    gpuText = "GPU ?";
    gpuCode = C_LABEL;
  } else {
    gpuText = "GPU " + proc.gpuIndex;
    gpuCode = ACCENTS[proc.gpuIndex % ACCENTS.length];
  }
  gpuText = gpuText.slice(0, gpuW).padEnd(gpuW);
  const user = (proc.user || "?").slice(0, userW).padEnd(userW);
  const mem = fmtProcMem(proc.usedMib).padStart(memW);
  let cmd = proc.command || "?";
  if (cmd.length > procW) cmd = "…" + cmd.slice(-(procW - 1));
  let line = "  " + painter.paint(gpuText, gpuCode, true) + " ";
  line += String(proc.pid).padStart(pidW) + " ";
  line += painter.paint(user, C_LABEL) + " ";
  if (memW) line += mem + " ";
  if (rtW) line += painter.paint(fmtDuration(proc.runtime).padEnd(rtW), C_LABEL) + " ";
  line += cmd;
  return line;
}

function tableLines(procs, shown, overflow, width, painter) {
  const cols = columnLayout(width);
  const gpuW = cols.gpuW;
  const pidW = cols.pidW;
  const userW = cols.userW;
  const memW = cols.memW;
  const rtW = cols.rtW;
  let header = "  " + "GPU".padEnd(gpuW) + " " + "PID".padStart(pidW) + " ";
  header += "USER".padEnd(userW) + " ";
  if (memW) header += "MEM".padStart(memW) + " ";
  if (rtW) header += "RUNTIME".padEnd(rtW) + " ";
  header += "PROCESS";
  const lines = [painter.paint(header, C_LABEL)];
  lines.push(painter.paint("─".repeat(Math.max(0, width - 2)), C_GROOVE));
  if (!procs.length) {
    lines.push(painter.paint("  No running processes found on any GPU.", C_LABEL));
    return lines;
  }
  for (const proc of procs.slice(0, shown)) {
    lines.push(procLine(proc, cols, painter));
  }
  if (overflow > 0) {
    lines.push(painter.paint("  … " + overflow + " more " + (overflow === 1 ? "process" : "processes") + " hidden", C_LABEL));
  }
  return lines;
}

function pad2(value) {
  return String(value).padStart(2, "0");
}

function formatTime(date) {
  return (
    date.getFullYear() +
    "-" +
    pad2(date.getMonth() + 1) +
    "-" +
    pad2(date.getDate()) +
    " " +
    pad2(date.getHours()) +
    ":" +
    pad2(date.getMinutes()) +
    ":" +
    pad2(date.getSeconds())
  );
}

function makeTitle(snap, width, painter) {
  const host = os.hostname();
  const gpuLabel = snap.gpus.length === 1 ? "GPU" : "GPUs";
  const procLabel = snap.procs.length === 1 ? "proc" : "procs";
  const left = " GPU Monitor · " + host + " · " + snap.gpus.length + " " + gpuLabel + " · " + snap.procs.length + " " + procLabel;
  const stamp = formatTime(snap.takenAt);
  const gap = width - dwidth(left) - stamp.length;
  if (gap >= 2) {
    return painter.paint(left, C_CYAN, true) + " ".repeat(gap) + painter.paint(stamp, C_LABEL);
  }
  return painter.paint(clip(left, width), C_CYAN, true);
}

function footerText(interval, isStatic) {
  if (isStatic || interval <= 0) {
    return " Ring=VRAM · Center=UTIL · Usage: gpu-tui -i 1 to refresh every second";
  }
  return " Ring=VRAM · Center=UTIL · Refresh every " + interval + "s · Ctrl-C to quit";
}

function renderFrame(snap, width, height, painter, interval, fit) {
  if (!snap.gpus.length) {
    return [
      painter.paint(" GPU Monitor", C_CYAN, true),
      painter.paint("─".repeat(Math.max(0, width - 2)), C_GROOVE),
      "",
      painter.paint("  No GPUs detected.", C_LABEL),
    ];
  }
  const layoutHeight = fit ? height : 1000000;
  const layout = chooseLayout(snap.gpus.length, snap.procs.length, width, layoutHeight);
  const cards = snap.gpus.map((gpu) =>
    buildCard(gpu, ACCENTS[gpu.index % ACCENTS.length], layout.ring, layout.cardW, painter),
  );
  const lines = [makeTitle(snap, width, painter), painter.paint("─".repeat(Math.max(0, width - 2)), C_GROOVE)];
  for (let start = 0; start < cards.length; start += layout.cols) {
    if (start) lines.push("");
    const chunk = cards.slice(start, start + layout.cols);
    for (let row = 0; row < chunk[0].length; row++) {
      lines.push(chunk.map((card) => card[row]).join("  "));
    }
  }
  lines.push("");
  const table = tableLines(snap.procs, layout.shown, layout.overflow, width, painter);
  for (const line of table) lines.push(line);
  lines.push(painter.paint(clip(footerText(interval, interval <= 0), width), C_LABEL));
  return lines;
}

function renderError(message, width, painter, interval) {
  const lines = [
    painter.paint(" GPU Monitor · Failed to read GPU info", C_RED, true),
    painter.paint("─".repeat(Math.max(0, width - 2)), C_GROOVE),
    "",
  ];
  for (const part of String(message).split(NL)) {
    lines.push(painter.paint(clip("  " + part, width), C_LABEL));
  }
  lines.push("");
  lines.push(painter.paint(clip(footerText(interval, false), width), C_LABEL));
  return lines;
}

function printHelp() {
  process.stdout.write(
    [
      "gpu-tui — Terminal GPU monitor (braille donut charts + process table)",
      "",
      "Usage:",
      "  gpu-tui            Print a single snapshot",
      "  gpu-tui -i 1       Refresh every 1s, Ctrl-C to quit",
      "  gpu-tui --color always",
      "",
      "Options:",
      "  -i, --interval <sec>   Refresh interval, e.g. 1 or 0.5",
      "      --color <mode>     auto | always | never (default: auto)",
      "  -h, --help             Show help",
      "  -v, --version          Show version",
      "",
    ].join(NL),
  );
}

function toNumber(text, label) {
  const value = Number(text);
  if (!Number.isFinite(value)) throw new Error(label + " must be a number");
  return value;
}

function toInteger(text, label) {
  const value = Number.parseInt(text, 10);
  if (!Number.isFinite(value)) throw new Error(label + " must be an integer");
  return value;
}

function parseArgs(argv) {
  const opts = { interval: 0, color: "auto", frames: 0 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      printHelp();
      process.exit(0);
    }
    if (arg === "-v" || arg === "--version") {
      process.stdout.write(pkg.version + NL);
      process.exit(0);
    }
    if (arg === "-i" || arg === "--interval") {
      if (i + 1 >= argv.length) throw new Error("Missing value for -i");
      opts.interval = toNumber(argv[++i], "Interval");
    } else if (arg.startsWith("--interval=")) {
      opts.interval = toNumber(arg.slice("--interval=".length), "Interval");
    } else if (arg === "--color") {
      if (i + 1 >= argv.length) throw new Error("Missing value for --color");
      opts.color = argv[++i];
    } else if (arg.startsWith("--color=")) {
      opts.color = arg.slice("--color=".length);
    } else if (arg === "-n" || arg === "--frames") {
      if (i + 1 >= argv.length) throw new Error("Missing value for -n");
      opts.frames = toInteger(argv[++i], "Frames");
    } else {
      throw new Error("Unknown option: " + arg + " (use -h for help)");
    }
  }
  if (opts.interval < 0) throw new Error("Interval cannot be negative");
  if (!["auto", "always", "never"].includes(opts.color)) {
    throw new Error("--color must be auto, always, or never");
  }
  return opts;
}

function termSize() {
  const envCols = Number.parseInt(process.env.COLUMNS || "", 10);
  const envRows = Number.parseInt(process.env.LINES || "", 10);
  const cols = Number.isFinite(envCols) && envCols > 0 ? envCols : process.stdout.columns || 100;
  const rows = Number.isFinite(envRows) && envRows > 0 ? envRows : process.stdout.rows || 40;
  return { cols, rows };
}

function makePainter(mode) {
  const term = process.env.TERM || "";
  let enabled;
  if (mode === "never") enabled = false;
  else if (mode === "always") enabled = true;
  else enabled = Boolean(process.stdout.isTTY) && term !== "" && term !== "dumb" && !process.env.NO_COLOR;
  const colors256 = term.includes("256color") || mode === "always";
  return new Painter(enabled, colors256);
}

function runOnce(opts, painter) {
  const size = termSize();
  const fit = Boolean(process.stdout.isTTY);
  const height = fit ? Math.max(12, size.rows - 1) : size.rows;
  let snap;
  try {
    snap = fetchSnapshot();
  } catch (err) {
    if (!(err instanceof SnapshotError)) throw err;
    process.stdout.write(renderError(err.message, size.cols, painter, opts.interval).join(NL) + NL);
    return 1;
  }
  const frame = renderFrame(snap, size.cols, height, painter, opts.interval, fit);
  process.stdout.write(frame.join(NL) + NL);
  return 0;
}

function runLoop(opts, painter) {
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    process.stdout.write(ESC + "[?25h" + ESC + "[?1049l");
  };
  const stop = () => {
    restore();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  process.on("exit", restore);
  process.stdout.write(ESC + "[?1049h" + ESC + "[?25l");
  let frames = 0;
  const tick = () => {
    const started = Date.now();
    const size = termSize();
    let lines;
    try {
      const snap = fetchSnapshot();
      lines = renderFrame(snap, size.cols, size.rows, painter, opts.interval, true);
    } catch (err) {
      if (!(err instanceof SnapshotError)) throw err;
      lines = renderError(err.message, size.cols, painter, opts.interval);
    }
    process.stdout.write(ESC + "[H" + lines.join(NL) + RESET + ESC + "[J");
    frames++;
    if (opts.frames && frames >= opts.frames) {
      restore();
      process.exit(0);
    }
    const delay = Math.max(0, opts.interval * 1000 - (Date.now() - started));
    setTimeout(tick, delay);
  };
  tick();
  return 0;
}

function main() {
  process.stdout.on("error", (err) => {
    if (err && err.code === "EPIPE") process.exit(0);
  });
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write("gpu-tui: " + err.message + NL);
    return 2;
  }
  const painter = makePainter(opts.color);
  if (opts.interval > 0 && process.stdout.isTTY) return runLoop(opts, painter);
  if (opts.interval > 0 && !process.stdout.isTTY) {
    process.stderr.write("Note: stdout is not a TTY; ignoring -i and printing a single snapshot." + NL);
  }
  return runOnce(opts, painter);
}

process.exitCode = main();
