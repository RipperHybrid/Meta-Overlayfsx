## v1.4.0 - Policy Engine, APatch Support & Friendly Deck WebUI

### Breaking Changes

- **State & Log Directory:** Logs and runtime state moved from `/data/adb/metamodule/overlayfsx.log` to `/data/adb/overlayfsx/`. Boot logs rotate under `/data/adb/overlayfsx/logs/` (newest 5 kept) and are tracked by `log=` in `module.prop`.
- **Removed `post-fs-data.sh`:** Logs are no longer wiped on boot and rotate once per boot.
- **Local Bundled Fonts:** The WebUI now uses bundled local Fredoka fonts instead of Google Fonts CDN.

### New Features

- **APatch Support:** Works on both KernelSU and APatch with automatic image SELinux context selection (`system_file` / `ksu_file`) and `post-mount.sh` double-run protection.
- **Mount Policy Engine (`overlayfsx policy`):** Skip modules and control mount order (`auto` by name or `manual` priorities `1..9999`) from the WebUI or CLI.
- **Mount Isolation & Verification:** Test-mounts modules individually when a combined mount fails, captures `dmesg` overlay lines on failure, tracks child-mount degradation, verifies mounts against `/proc/self/mountinfo`, and writes `/data/adb/overlayfsx/mount-result.json`.
- **Journaled Boot Compaction & Swap Recovery:** Handles `/data/adb/overlayfsx/optimize` before mounting with read-only verification and rollback (`compact-image.journal`), plus swap recovery journals (`swap-*.journal`) for staged updates.
- **On-Disk Size & Pending Status:** Settings displays allocated sparse disk size (`On-disk size`) and disables **Compact storage** once scheduled. Dashboard shows pending core updates and scheduled compaction (`Reboot needed`).

### WebUI Redesign (Friendly Deck)

- Replaced the glassmorphism theme and donut chart with the Friendly Deck layout, local Fredoka typography, large status tiles, and swipe navigation.
- **Dashboard:** Status banner with pending update/compaction states, active/partial/failed/stored counts, storage progress bar, and partition bars.
- **Modules:** Live per-file verification, overridden counts, planned vs live conflicts, child-mount fallbacks, mount errors, skip-mount warnings, and policy/priority details.
- **Settings:** Policy editor with manual priority reordering and JSON copy, multi-boot log picker/viewer with raw copy, `On-disk size` reporting, locked compaction button, and core uninstall/restore.

### Improvements

- **Improved `inspect`:** Kept existing `/proc/mounts` inspection and conflict reporting, and added parallel `jwalk` scanning, live target file verification (size, mode, file type, mtime), `active`/`partial`/`failed`/`no_overlay` states, `mount_status`, `partition_states`, and `serde_json` output.
- **Improved boot `module.prop` status:** Replaced shell JSON grepping with `overlayfsx inspect --desc` (`0`/`1` exit codes), added `Partial`/`Failed`/`Mount`/`Update` segments, and added an `EXIT` trap for early failures (`| Reboot to retry` only on non-zero exit).
- **Improved staged module updates:** Replaced direct `rm -rf`/`mv` swaps with stale staging cleanup (from @rayrzy in #1) and atomic `_update.tmp`/`.old` staging (also worked on independently by @zwz211123 in #3), plus free-space checks, copy verification, SELinux mirroring, and `.replace` handling.
- **Improved mount reliability:** Unified 3-attempt image mount and read-only verification retries with real `losetup`/`mount` error reporting across installer, boot, and uninstall scripts.
- **Improved `post-mount.sh` and uninstall:** Resolved `ksud` and fixed the canonical `/data/adb/modules/meta-overlayfsx/mnt` path in `post-mount.sh`; added ID validation, staged suffix cleanup, fallback scanning, trace logging, and `/data/adb/overlayfsx` cleanup to uninstall.
- **Improved WebUI logging:** Logs module, core, compaction, and policy actions alongside parsed boot logs, and preserves valid `log=` pointers on updates.

### Contributors

- @rayrzy - stale staging cleanup, temp-dir handling, and fixes referenced from #1.
- @zwz211123 - issue report (#2) and parallel safe-staging, rollback, and optimization work in #3.
