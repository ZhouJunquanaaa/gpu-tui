# gpu-tui

[![CI](https://github.com/ZhouJunquanaaa/gpu-tui/actions/workflows/ci.yml/badge.svg)](https://github.com/ZhouJunquanaaa/gpu-tui/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](https://nodejs.org)

Terminal GPU monitor with braille donut charts. Memory usage is drawn as a ring,
compute utilization sits in the center, and every process in the table is mapped
to a concrete GPU index instead of only the model name.

Zero runtime dependencies. Requires only Node.js and `nvidia-smi`.

## Preview

```
 GPU 监控 · ubuntu · 4 卡 · 3 进程                           2026-11-28 01:38:07
──────────────────────────────────────────────────────────────────────────────
  GPU 0 · RTX 4090    GPU 1 · RTX 4090    GPU 2 · RTX 4090    GPU 3 · RTX 4090
     ⢀⢔⢔⢔⣶⣶⣦⣄            ⢀⢔⢔⢔⣶⣶⣦⣄            ⢀⢔⢔⢔⢔⢔⢄⢄            ⢀⢔⢔⢔⣶⣶⣦⣄
   ⣠⣿⠟⠁    ⠉⠻⣿⣄        ⣠⣿⠟⠁    ⠉⠻⣿⣄        ⢀⢕⠕⠁    ⠁⠑⢕⢄        ⢀⢕⠕⠁    ⠉⠻⣿⣄
  ⢰⣿⠃  UTIL  ⠘⣿⡆      ⢰⣿⠃  UTIL  ⠘⣿⡆      ⢐⢕⠁  UTIL  ⠐⢕⠄      ⢐⢕⠁  UTIL  ⠘⣿⡆
  ⢸⣿   100%   ⣿⡇      ⢸⣿   100%   ⣿⡇      ⢐⢕    0%    ⢕⠅      ⢐⢕   81%    ⣿⡇
  ⠸⣿⡄        ⢠⣿⠇      ⠸⣿⡄        ⢠⣿⠇      ⠐⢕⠄        ⢀⢕⠅      ⠐⢕⠄        ⢠⣿⠇
   ⠙⣿⣦⣀    ⣀⣴⣿⠋        ⠙⣿⣦⣀    ⣀⣴⣿⠋        ⠑⢕⢄⢀    ⢀⢔⢕⠁        ⠑⢕⢄⢀    ⢀⢔⢕⠋
     ⠙⠻⠿⠿⠿⠿⠟⠋            ⠙⠻⠿⠿⠿⠿⠟⠋            ⠑⠑⠕⠕⠕⠕⠕⠁            ⠑⠑⠕⠕⠕⠕⠕⠁
  MEM 22/24G 90%      MEM 22/24G 90%      MEM 0/24G 0%        MEM 9/24G 36%
  80°C · 426W         87°C · 387W         36°C · 28W          64°C · 280W

  GPU         PID USER             MEM RUNTIME    PROCESS
──────────────────────────────────────────────────────────────────────────────
  GPU 0   2864005 zjq        22100 MiB 40m34s     …conda/envs/concept/bin/python
  GPU 1   2864006 zjq        22100 MiB 40m34s     …conda/envs/concept/bin/python
  GPU 3   2811318 lizihao     8840 MiB 1h13m      …onda/envs/reid_vlm/bin/python
 环形图=显存占用 · 环心=算力占用 · 用法：gpu-tui -i 1 每秒刷新
```

## Features

- Per-GPU ring chart: the filled arc is used VRAM, the dotted track is free VRAM.
- Ring colors follow memory pressure (green, yellow, orange, red).
- Compute utilization is shown inside the ring.
- Process table below the rings, with a GPU index column and matching per-GPU colors.
- GPU indexes come from `nvidia-smi` UUIDs, so identical cards are still distinguishable.
- Adaptive layout from narrow to wide terminals. Short terminals fold extra processes into a summary line.
- `-i 1` live refresh with alternate screen, and clean terminal restore on Ctrl-C.
- No dependencies. Only Node.js 18+ and the NVIDIA driver.

## Requirements

- Linux with an NVIDIA GPU driver installed (`nvidia-smi` on PATH).
- Node.js 18 or newer.
- `ps` (procps) is used for user and runtime columns; without it those fields show `?` and `-`.

## Install

```bash
npm install -g gpu-tui
```

Or run without installing:

```bash
npx gpu-tui
```

## Usage

```bash
gpu-tui              # one snapshot
gpu-tui -i 1         # refresh every second, Ctrl-C to quit
gpu-tui -i 0.5       # fractional interval
gpu-tui --color always
```

The package also installs a `gpu` alias bin. If a `gpu` command already exists on your
system, remember that global installs can shadow it.

## Options

| Option | Description |
| --- | --- |
| `-i, --interval <seconds>` | Refresh interval. Without it a single snapshot is printed. |
| `--color <auto\|always\|never>` | Color policy. Default `auto`. |
| `-h, --help` | Show help. |
| `-v, --version` | Show version. |

## How it works

The ring is rendered with Unicode braille characters, which gives a fine-grained
dot matrix inside a text terminal. The filled portion starts at 12 o clock and
moves clockwise; the rest is drawn as a sparse track so the chart also reads well
without color.

GPU information comes from `nvidia-smi --query-gpu=...` and process information
from `nvidia-smi --query-compute-apps=...`. The `gpu_uuid` field is mapped back to
the GPU index, which is why the process table can show the exact card.

## Notes

- If `NO_COLOR` is set, color is disabled automatically. Use `--color always` to force it.
- When output is not a terminal, `-i` is ignored and one snapshot is printed, so piping works.
- The title and footer are localized in Chinese; the table headers stay ASCII for alignment.

## Development

```bash
git clone https://github.com/ZhouJunquanaaa/gpu-tui.git
cd gpu-tui
npm test
node bin/gpu-tui.js
```

There is no build step and there are no runtime dependencies. Tests use fake
`nvidia-smi` scripts, so they run without a GPU.

## Releasing

1. `npm version patch` (or minor / major).
2. `git push && git push --tags`.
3. The `Publish` workflow publishes to npm on a `v*` tag. It needs an
   `NPM_TOKEN` repository secret.

## License

MIT
