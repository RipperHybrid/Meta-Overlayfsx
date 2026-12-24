# OverlayFsx Feature Documentation

[Back to README](../../README.md)

## Contents

- [Overview](#overview)
- [WebUI](#webui)
- [Paths](#paths)
- [Mounts and conflicts](#mounts-and-conflicts)
- [Mount policy](#mount-policy)
- [Storage cleanup](#storage-cleanup)
- [Logs](#logs)
- [Install and updates](#install-and-updates)
- [Uninstall](#uninstall)
- [CLI reference](#cli-reference)
- [Notes](#notes)

## Overview

OverlayFsx keeps module file changes in one 2 GB sparse ext4 image and applies them with OverlayFS at boot. In KernelSU or APatch, the module is called **OverlayFS Enhanced** (`meta-overlayfsx`).

There is no daemon. Boot scripts mount the image, run the binary, and the kernel keeps overlays until reboot.

This project only handles module file overlays. It does not add firewall, DNS, VPN, or app-control features.

## WebUI

The WebUI uses the offline-safe Friendly Deck layout with local fonts and swipe navigation between pages.

### Dashboard

- Mount status banner, including pending OverlayFSx updates and scheduled storage compaction.
- Counts for active, partial, failed, and stored modules.
- Storage usage bar, partition breakdown, and root manager details.

### Modules

- Lists modules stored in the image.
- Search, enable, disable, remove, restore, and view details.
- Shows live file checks, overridden files, planned and live conflicts, mount errors, and skip-mount warnings.

### Settings

- Storage summary with logical image size, used space, and real on-disk size.
- Queue storage compaction for the next boot (button disables once scheduled).
- View, switch between, and copy boot logs.
- Edit mount policy (skip modules and manual mount order) with JSON copy.
- Mark the core module for removal or restore it.

### About

- Module info, paths, and credits.

Conflicts are reported, not fixed automatically. The first module in mount order wins.

## Paths

| Path | Purpose |
| --- | --- |
| `/data/adb/modules/<id>` | Module metadata and flags |
| `/data/adb/metamodule/modules.img` | 2 GB sparse ext4 image with module files |
| `/data/adb/metamodule/mnt/<id>` | Mounted module files |
| `/data/adb/modules/.rw` | Overlay upper and work dirs |
| `/data/adb/overlayfsx` | Logs, policy, mount results, and compaction state |

## Mounts and conflicts

OverlayFsx applies enabled modules from the image. It skips modules with `disable`, `skip_mount`, or a policy disable flag, and skips folders without `module.prop`.

Only partitions with files are mounted. Symlink partitions are skipped. If a combined mount fails, bad modules are isolated so working modules still mount.

Image mounts and checks retry automatically if a temporary mount error happens, and failures are written to the boot log and module description.

The WebUI and `inspect` read live `/proc/mounts` and check overlaid files directly against the system, so they reflect what is active right now.

## Mount policy

Policy controls which modules are skipped and how mount order is chosen.

- **Auto** sorts by module name.
- **Manual** uses saved priorities (`1..9999`, lower number loads first and wins conflicts).
- Policy is edited in Settings or with the CLI commands below.
- Old policy entries are updated to the current format when saved.

## Storage cleanup

The **Compact storage** button in Settings schedules cleanup for the next boot and stays disabled as **Compaction scheduled** until reboot.

Compaction runs before the image is mounted, reclaims unused space inside the sparse image, and verifies the image before replacing it. You can compare real space savings with the **On-disk size** row in Settings.

## Logs

- Keeps the newest 5 boot logs under `/data/adb/overlayfsx/logs`.
- Valid current logs are preserved across updates.
- You can pick, refresh, and copy raw boot logs from **Settings -> View logs**.
- WebUI actions (enabling/pausing/removing modules, compaction, policy edits, and core uninstall) are recorded in the same log.

## Install and updates

OverlayFsx supports KernelSU and APatch on `arm64-v8a` and `x86_64`.

First install:

- Creates a 2 GB sparse ext4 image.
- Can move existing and pending modules into the image.
- **Volume Up** moves modules.
- **Volume Down** or no key press skips module sync.

Updates:

- Copies and verifies the existing image so installed modules stay intact.
- Preserves the current log pointer when valid.

Module installs:

- New modules with overlay files are staged safely and applied on the next boot.
- Modules without overlay files, or with `skip_mount`, stay in normal module storage.

## Uninstall

Removing the core module disables moved modules (falling back to scanning `/data/adb/modules` if the image cannot be mounted) and removes OverlayFsx state. Removing a normal module removes its payload from the image.

## CLI reference

Binary path:

- `/data/adb/modules/meta-overlayfsx/overlayfsx`
- Boot path: `/data/adb/metamodule/overlayfsx`

Use the full path or run the binary from its own directory.

| Command | Purpose |
| --- | --- |
| `overlayfsx` | Mount enabled modules |
| `overlayfsx inspect` | Show live mounts and conflicts |
| `overlayfsx inspect -r` | Show inspect JSON |
| `overlayfsx inspect --desc` | Print single-line `module.prop` summary (exit `0` ok, `1` error) |
| `overlayfsx policy show [--raw]` | Show policy |
| `overlayfsx policy import` | Read policy JSON from stdin |
| `overlayfsx policy set-order auto\|manual` | Set order mode |
| `overlayfsx policy set-priority <module_id> <n>` | Set module priority |
| `overlayfsx policy clear-priority <module_id>` | Remove module priority |
| `overlayfsx policy disable-module <module_id>` | Skip module |
| `overlayfsx policy enable-module <module_id>` | Allow module |
| `overlayfsx xcp <src> <dst> [--punch-hole]` | Copy sparse file |
| `overlayfsx -h` / `--help` | Show help |

## Notes

- Mount scanning covers `system`, `vendor`, `product`, `system_ext`, `odm`, and `oem`.
