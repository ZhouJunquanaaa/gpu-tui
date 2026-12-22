"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const NL = String.fromCharCode(10);
const ESC = String.fromCharCode(27);
const CLI = path.join(__dirname, "..", "bin", "gpu-tui.js");
const pkg = require("../package.json");

const GOOD_SMI = [
  "#!/bin/sh",
  "case \"$*\" in",
  "  *--query-gpu*)",
  "    echo \"0, GPU-aaa, NVIDIA GeForce RTX 4090, 22110, 24564, 100, 78, 157.51, 450.00, 100\"",
  "    echo \"1, GPU-bbb, NVIDIA GeForce RTX 4090, 22110, 24564, 100, 89, 394.82, 450.00, 100\"",
  "    echo \"2, GPU-ccc, NVIDIA GeForce RTX 4090, 1, 24564, 0, 36, 27.51, 450.00, 32\"",
  "    echo \"3, GPU-ddd, NVIDIA GeForce RTX 4090, 8854, 24564, 80, 63, 279.13, 450.00, 73\"",
  "    ;;",
  "  *--query-compute-apps*)",
  "    echo \"900001, GPU-aaa, 22100, /data/zjq/.conda/envs/concept/bin/python\"",
  "    echo \"900002, GPU-aaa, 1200, /usr/bin/python3\"",
  "    echo \"900003, GPU-ddd, 8840, /data/lizihao/.conda/envs/reid_vlm/bin/python\"",
  "    ;;",
  "esac",
  "exit 0",
  "",
].join(NL);

const FAIL_SMI = [
  "#!/bin/sh",
  "echo \"NVIDIA-SMI has failed because it could not communicate with the NVIDIA driver.\" >&2",
  "exit 3",
  "",
].join(NL);

function makeFake(content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gpu-tui-test-"));
  fs.writeFileSync(path.join(dir, "nvidia-smi"), content, { mode: 0o755 });
  return dir;
}

function runCli(args, extraEnv) {
  const env = { ...process.env, COLUMNS: "120", LINES: "40", NO_COLOR: "1", ...extraEnv };
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env });
}

function withPath(dir) {
  return dir + path.delimiter + (process.env.PATH || "");
}

test("renders rings, utilization and per-GPU process mapping", () => {
  const dir = makeFake(GOOD_SMI);
  try {
    const res = runCli(["--color", "never"], { PATH: withPath(dir) });
    assert.equal(res.status, 0);
    const out = res.stdout;
    assert.match(out, /GPU 0 · RTX 4090/);
    assert.match(out, /UTIL/);
    assert.match(out, /100%/);
    assert.match(out, /GPU 0\s+900001/);
    assert.match(out, /GPU 0\s+900002/);
    assert.match(out, /GPU 3\s+900003/);
    assert.match(out, /concept\/bin\/python/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("reports nvidia-smi failures and exits with code 1", () => {
  const dir = makeFake(FAIL_SMI);
  try {
    const res = runCli(["--color", "never"], { PATH: withPath(dir) });
    assert.equal(res.status, 1);
    assert.match(res.stdout, /Failed to read GPU info/);
    assert.match(res.stdout, /could not communicate/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("reports a missing nvidia-smi binary", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gpu-tui-empty-"));
  try {
    const res = runCli(["--color", "never"], { PATH: dir });
    assert.equal(res.status, 1);
    assert.match(res.stdout, /nvidia-smi not found/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("prints help and version", () => {
  const help = runCli(["--help"]);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--interval/);
  const version = runCli(["--version"]);
  assert.equal(version.status, 0);
  assert.equal(version.stdout.trim(), pkg.version);
});

test("color is off by default in a pipe and can be forced", () => {
  const dir = makeFake(GOOD_SMI);
  try {
    const plain = runCli(["--color", "never"], { PATH: withPath(dir) });
    assert.ok(!plain.stdout.includes(ESC + "["));
    const colored = runCli(["--color", "always"], { PATH: withPath(dir) });
    assert.ok(colored.stdout.includes(ESC + "[38;5;"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ignores the interval when stdout is not a terminal", () => {
  const dir = makeFake(GOOD_SMI);
  try {
    const res = runCli(["-i", "1"], { PATH: withPath(dir) });
    assert.equal(res.status, 0);
    assert.match(res.stderr, /not a TTY/);
    assert.equal(res.stdout.split("GPU Monitor ·").length - 1, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("rejects a negative interval", () => {
  const res = runCli(["-i", "-1"]);
  assert.equal(res.status, 2);
  assert.match(res.stderr, /Interval cannot be negative/);
});
