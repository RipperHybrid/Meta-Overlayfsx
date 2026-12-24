# OverlayFsx

<div align="center">

![Build Status](https://img.shields.io/github/actions/workflow/status/RipperHybrid/Meta-Overlayfsx/build.yml?branch=Master&style=flat&color=purple&label=Build&logo=github)
![License](https://img.shields.io/github/license/RipperHybrid/Meta-Overlayfsx?style=flat&color=blue)

</div>

OverlayFsx stores module file changes in a single 2 GB sparse ext4 image and mounts them at boot with OverlayFS. In KernelSU or APatch, it appears as **OverlayFS Enhanced** (`meta-overlayfsx`).

There is no background daemon. Overlays are mounted once at boot and managed by the kernel until reboot.

See [Feature Documentation](.github/resources/feature.md) for paths and CLI details, and [changelog.md](changelog.md) for release notes.

## Features

- Works with KernelSU and APatch (`arm64-v8a` and `x86_64`).
- Offline-ready WebUI with dashboard, module manager, policy editor, and log viewer.
- Live mount inspection and per-file verification against the running system.
- Conflict reporting with auto or manual module priority ordering (`1..9999`).
- Skip specific modules at boot without deleting their files.
- Module isolation so a failing module does not break working ones.
- Safe staged module updates with free-space checks and boot recovery.
- Sparse image compaction with real on-disk size reporting.
- Rotating boot logs (newest 5 kept) shared with WebUI actions.

## Install

1. Download the latest zip from Releases.
2. Install it in KernelSU Manager or APatch.
3. Reboot.

On first install, you can choose whether to move existing modules into the image:

- **Volume Up**: move modules.
- **Volume Down** or timeout: skip.

## CLI

The WebUI covers normal usage. For scripting or debugging, see the [CLI reference](.github/resources/feature.md#cli-reference).

## Build

Requirements:

- `cargo`
- `cross` or `cargo-ndk`
- Android targets for the selected build tool

```bash
./build.sh
```

Binaries and module files are written to `target/module`.

## Reporting Issues

This is a modified fork. Report bugs related to the WebUI, kernel inspector, module sync, or fork-specific features to [@RipperHybrid](https://github.com/RipperHybrid). Do not report fork-specific issues to the original KernelSU maintainers.

## Credits

### Fork Maintainer

- **AshBorn** ([@RipperHybrid](https://github.com/RipperHybrid)) - WebUI, kernel inspector, module sync, UI/UX, and maintenance.

### Original Base Project

- [weishu / tiann](https://github.com/tiann)
- [Ylarod](https://github.com/Ylarod)
- [Wang Han](https://github.com/aviraxp)
- [7a72](https://github.com/7a72)

### Community Contributions

- @rayrzy - stale staging cleanup and temp-dir handling.
- @zwz211123 - atomic staged-update publishing.

### Open Source

Built with open-source libraries including `hole-punch`, `rustix`, `procfs`, `jwalk`, `serde`, and `serde_json`.
