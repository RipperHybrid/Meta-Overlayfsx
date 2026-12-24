// Real-time kernel mount inspector for overlayfsx
// Reads /proc/mounts and mount-result.json to report live overlays
// Verifies overlaid files against target paths for size, mode, type, and mtime
// Left-to-right lowerdir order decides the winner on file conflicts
// Supports human output, compact JSON (-r), and module.prop summary (--desc)

use anyhow::{bail, Context, Result};
use jwalk::WalkDir;
use log::info;
use serde::Serialize;
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use crate::defs::{MODULE_CONTENT_DIR, MODULE_METADATA_DIR, MOUNT_RESULT_FILE};
use crate::mount::{collect_enabled_modules, MountDegradation, MountModuleFailure, MountResult};

struct FileEntry {
    virtual_path: String,
    source: PathBuf,
    target: PathBuf,
}

#[derive(Serialize)]
struct FileResult {
    source: String,
    target: String,
    status: String,
}

#[derive(Serialize)]
struct ModuleInfo {
    id: String,
    files: usize,
    partitions: Vec<String>,
    state: String,
    files_total: usize,
    files_live: usize,
    files_overridden: usize,
    files_missing: usize,
    file_results: Vec<FileResult>,
}

#[derive(Serialize)]
struct PartitionState {
    name: String,
    status: String,
    mounted_modules: Vec<String>,
    failed_modules: Vec<MountModuleFailure>,
    degraded: Vec<MountDegradation>,
    error: Option<String>,
    mount_present: bool,
}

#[derive(Serialize)]
struct ConflictInfo {
    file: String,
    winner: String,
    ignored: Vec<String>,
}

#[derive(Serialize)]
struct Stats {
    total_overlaid: usize,
    total_conflicted: usize,
    active: usize,
    partial: usize,
    failed: usize,
    no_overlay: usize,
}

#[derive(Serialize)]
struct InspectResult {
    status: String,
    partitions: Vec<String>,
    modules: Vec<ModuleInfo>,
    conflicts: Vec<ConflictInfo>,
    stats: Stats,
    mount_status: String,
    partition_states: Vec<PartitionState>,
}

#[derive(Serialize)]
struct InspectError {
    status: String,
    message: String,
}

fn walk_dir_parallel(dir: &Path, base: &Path) -> Vec<String> {
    WalkDir::new(dir)
        .into_iter()
        .filter_map(|entry| entry.ok())
        .filter(|entry| entry.file_type().is_file())
        .filter_map(|entry| {
            entry
                .path()
                .strip_prefix(base)
                .ok()
                .map(|rel| rel.display().to_string())
        })
        .collect()
}

fn extract_from_mnt_path(path: &str) -> Option<(String, String)> {
    let idx = path.find("/mnt/")?;
    let content_dir = path[..idx + 4].to_string();
    let remainder = &path[idx + 5..];
    let module_id = remainder.split('/').next().filter(|s| !s.is_empty())?;
    Some((module_id.to_string(), content_dir))
}

fn file_matches(source: &Path, target: &Path) -> bool {
    crate::mount::file_matches(source, target)
}

fn read_mount_result() -> Option<MountResult> {
    let path = std::env::var("MOUNT_RESULT_FILE").unwrap_or_else(|_| MOUNT_RESULT_FILE.to_string());
    let data = fs::read_to_string(path).ok()?;
    serde_json::from_str(&data).ok()
}

fn display_partition_name(name: &str) -> String {
    if name.starts_with('/') {
        name.to_string()
    } else {
        format!("/{name}")
    }
}

fn partition_base(mount_point: &str) -> Option<String> {
    mount_point
        .trim_start_matches('/')
        .split('/')
        .next()
        .filter(|name| !name.is_empty())
        .map(str::to_string)
}

fn winner_order(partition: &str, providers: &[String], mount_result: &Option<MountResult>) -> Vec<String> {
    let mounted = mount_result
        .as_ref()
        .and_then(|result| result.partitions.get(partition))
        .map(|partition| partition.mounted_modules.clone())
        .unwrap_or_default();
    if mounted.is_empty() {
        let mut sorted = providers.to_vec();
        sorted.sort();
        return sorted;
    }
    mounted
        .into_iter()
        .filter(|module_id| providers.contains(module_id))
        .collect()
}

fn path_within(path: &str, root: &str) -> bool {
    let root = root.trim_end_matches('/');
    path == root || path.starts_with(&format!("{root}/"))
}

fn logical_partition(partition: &str, relative: &str) -> String {
    match relative.splitn(2, '/').next().filter(|s| !s.is_empty()) {
        Some(dir) if relative.contains('/') => format!("/{partition}/{dir}"),
        _ => format!("/{partition}"),
    }
}

fn format_description(stats: &Stats, mount_status: &str) -> String {
    let mut parts = vec![format!("📦 Modules Active: {}", stats.active)];
    if stats.partial > 0 {
        parts.push(format!("Partial: {}", stats.partial));
    }
    if stats.failed > 0 {
        parts.push(format!("Failed: {}", stats.failed));
    }
    if stats.total_conflicted > 0 {
        parts.push("File Conflicts: ☢️ True".to_string());
    }
    match mount_status {
        "partial" => parts.push("Mount: Partial".to_string()),
        "failed" => parts.push("Mount: Failed".to_string()),
        _ => {}
    }
    parts.join(" | ")
}

pub fn run(args: &[String]) -> Result<()> {
    let mut is_raw = false;
    let mut is_desc = false;
    for arg in args {
        match arg.as_str() {
            "-r" | "--raw" => is_raw = true,
            "--desc" => is_desc = true,
            other => bail!("unexpected inspect argument: {other}"),
        }
    }
    if is_raw && is_desc {
        bail!("cannot combine --raw and --desc");
    }

    if !is_raw && !is_desc {
        info!(target: "overlayfsx::inspect", "Meta OverlayFS - Real-Time Kernel Inspector");
        info!(target: "overlayfsx::inspect", "Querying /proc/mounts for actual active overlays...");
    }

    // A /proc/mounts read failure must not become zero mounts
    // Lost root and SELinux denials now surface as real errors
    let mounts_data = match fs::read_to_string("/proc/mounts")
        .context("CRITICAL: Failed to read /proc/mounts. Are we running as root?")
    {
        Ok(data) => data,
        Err(e) => {
            if is_raw {
                let err = InspectError {
                    status: "error".to_string(),
                    message: format!("{:#}", e),
                };
                println!("{}", serde_json::to_string(&err).unwrap());
                return Ok(());
            } else {
                return Err(e);
            }
        }
    };
    let env_content_dir = std::env::var("MODULE_CONTENT_DIR").ok();
    let mut active_partitions: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut resolved_content_dir = env_content_dir.clone().unwrap_or_default();
    let mount_result = read_mount_result();

    // Pass 1 reads OverlayFS mounts created by the fsopen new-style kernel path
    // Overlay lowerdir paths are the kernel-confirmed module stack
    for line in mounts_data.lines() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() < 4 {
            continue;
        }

        let mount_point = parts[1];
        let fs_type = parts[2];
        let options = parts[3];

        if fs_type != "overlay" {
            continue;
        }

        if let Some(lowerdir_str) = options.split(',').find(|s| s.starts_with("lowerdir=")) {
            // Each lowerdir segment is a colon-separated absolute path the kernel stacks
            // Every segment is scanned to identify lowerdirs owned by this module set
            let paths = lowerdir_str.trim_start_matches("lowerdir=");
            let mut modules_in_order = Vec::new();
            let mut is_our_mount = false;

            for path in paths.split(':') {
                // Strategy 1: env var is set, check if this segment lives under it
                let matched = if !resolved_content_dir.is_empty() {
                    let prefix = format!("{}/", resolved_content_dir);
                    if path.starts_with(&prefix) {
                        let remainder = &path[prefix.len()..];
                        if let Some(module_id) = remainder.split('/').next().filter(|s| !s.is_empty()) {
                            if !modules_in_order.contains(&module_id.to_string()) {
                                modules_in_order.push(module_id.to_string());
                            }
                            true
                        } else {
                            false
                        }
                    } else {
                        false
                    }
                } else {
                    false
                };

                // Strategy 2: no env var, derive the content dir from the path itself
                if !matched {
                    if let Some((module_id, content_dir)) = extract_from_mnt_path(path) {
                        if path.contains("/data/adb/") {
                            is_our_mount = true;
                            if resolved_content_dir.is_empty() {
                                resolved_content_dir = content_dir;
                            }
                            if !modules_in_order.contains(&module_id) {
                                modules_in_order.push(module_id);
                            }
                        }
                    }
                } else {
                    is_our_mount = true;
                }
            }

            if is_our_mount {
                active_partitions.insert(mount_point.to_string(), modules_in_order);
            }
        }
    }

    // Pass 2 maps legacy bind mounts from the mount() fallback
    // fsopen rejection makes the kernel mount individual dirs instead
    // They expose content paths directly as mount sources instead of lowerdirs
    // Example source: <content_dir>/<module_id>/product/media at /product/media
    for line in mounts_data.lines() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() < 3 {
            continue;
        }

        let source = parts[0];
        let mount_point = parts[1];
        let fs_type = parts[2];

        if fs_type == "overlay" {
            continue;
        }

        // Strategy 1: match source against the already-resolved content dir
        let matched = if !resolved_content_dir.is_empty() {
            let prefix = format!("{}/", resolved_content_dir);
            if source.starts_with(&prefix) {
                let remainder = &source[prefix.len()..];
                if let Some(module_id) = remainder.splitn(2, '/').next().filter(|s| !s.is_empty()) {
                    let entry = active_partitions.entry(mount_point.to_string()).or_default();
                    if !entry.contains(&module_id.to_string()) {
                        entry.push(module_id.to_string());
                    }
                    true
                } else {
                    false
                }
            } else {
                false
            }
        } else {
            false
        };

        // Strategy 2: content dir not yet known, extract it from the source path
        if !matched {
            if let Some((module_id, content_dir)) = extract_from_mnt_path(source) {
                if source.contains("/data/adb/") {
                    if resolved_content_dir.is_empty() {
                        resolved_content_dir = content_dir;
                    }
                    let entry = active_partitions.entry(mount_point.to_string()).or_default();
                    if !entry.contains(&module_id) {
                        entry.push(module_id);
                    }
                }
            }
        }
    }

    if resolved_content_dir.is_empty() {
        resolved_content_dir = MODULE_CONTENT_DIR.to_string();
    }

    let mount_status = mount_result
        .as_ref()
        .map(|result| result.status.clone())
        .unwrap_or_else(|| "unknown".to_string());

    let mut partition_names = Vec::new();
    if let Some(result) = &mount_result {
        for name in result.partitions.keys() {
            let name = name.trim_matches('/').to_string();
            if !name.is_empty() && !partition_names.contains(&name) {
                partition_names.push(name);
            }
        }
    }
    for mount_point in active_partitions.keys() {
        if let Some(name) = partition_base(mount_point) {
            if !partition_names.contains(&name) {
                partition_names.push(name);
            }
        }
    }
    partition_names.sort();

    let partition_states = partition_names
        .into_iter()
        .map(|name| {
            let partition_path = format!("/{name}");
            let mount_present = active_partitions
                .keys()
                .any(|mount_point| mount_point == &partition_path || mount_point.starts_with(&format!("{partition_path}/")));
            if let Some(partition) = mount_result
                .as_ref()
                .and_then(|result| result.partitions.get(&name))
            {
                PartitionState {
                    name,
                    status: partition.status.clone(),
                    mounted_modules: partition.mounted_modules.clone(),
                    failed_modules: partition.failed_modules.clone(),
                    degraded: partition.degraded.clone(),
                    error: partition.error.clone(),
                    mount_present,
                }
            } else {
                let mut mounted_modules = Vec::new();
                for (mount_point, modules) in &active_partitions {
                    if partition_base(mount_point).as_deref() != Some(name.as_str()) {
                        continue;
                    }
                    for module_id in modules {
                        if !mounted_modules.contains(module_id) {
                            mounted_modules.push(module_id.clone());
                        }
                    }
                }
                PartitionState {
                    name,
                    status: if mount_present { "ok" } else { "skipped" }.to_string(),
                    mounted_modules,
                    failed_modules: Vec::new(),
                    degraded: Vec::new(),
                    error: None,
                    mount_present,
                }
            }
        })
        .collect::<Vec<_>>();

    if active_partitions.is_empty() && mount_status == "ok" {
        let skipped: std::collections::HashSet<&str> = mount_result
            .as_ref()
            .map(|result| result.plan.skipped.iter().map(|item| item.id.as_str()).collect())
            .unwrap_or_default();
        let expected_mounts = mount_result.as_ref().map(|result| {
            result.partitions.values().any(|partition| {
                partition.mounted_modules.iter().any(|id| !skipped.contains(id.as_str()))
                    || partition.failed_modules.iter().any(|item| !skipped.contains(item.id.as_str()))
                    || partition.status == "partial"
                    || partition.status == "failed"
            })
        }).unwrap_or(false);
        if expected_mounts {
            if is_raw {
                let err = InspectError {
                    status: "error".to_string(),
                    message: "No active Meta OverlayFS mounts found in the kernel.".to_string(),
                };
                println!("{}", serde_json::to_string(&err).unwrap());
            } else if is_desc {
                bail!("No active Meta OverlayFS mounts found in the kernel.");
            } else {
                info!(target: "overlayfsx::inspect", "CRITICAL: No active Meta OverlayFS mounts found in the kernel.");
                info!(target: "overlayfsx::inspect", "The mount process likely failed or the device has not rebooted.");
            }
            return Ok(());
        }
    }

    // Collapse sub-paths so the display array only shows top-level partition roots
    // If both /product and /product/media exist, /product/media is hidden
    let mut display_partitions: Vec<String> = Vec::new();
    for partition in active_partitions.keys() {
        let mut is_sub = false;
        for base in &display_partitions {
            if partition.starts_with(&format!("{}/", base)) {
                is_sub = true;
                break;
            }
        }
        if !is_sub {
            display_partitions.push(partition.clone());
        }
    }
    for partition in &partition_states {
        if partition.status == "skipped" {
            continue;
        }
        let name = display_partition_name(&partition.name);
        if !display_partitions.contains(&name) {
            display_partitions.push(name);
        }
    }

    if !is_raw && !is_desc {
        info!(target: "overlayfsx::inspect", "Mounted: {}", display_partitions.join(", "));
    }

    let metadata_dir = std::env::var("MODULE_METADATA_DIR")
        .unwrap_or_else(|_| MODULE_METADATA_DIR.to_string());
    let mut ordered_modules = Vec::new();
    for modules in active_partitions.values() {
        for module_id in modules {
            if !ordered_modules.contains(module_id) {
                ordered_modules.push(module_id.clone());
            }
        }
    }
    if let Ok(enabled) = collect_enabled_modules(&metadata_dir) {
        for module_id in enabled {
            if !ordered_modules.contains(&module_id) {
                ordered_modules.push(module_id);
            }
        }
    }

    // Walk the file tree under each kernel-confirmed partition for every module
    // Sub-partition paths like /system/fonts come from file paths
    // Android does not always create separate mounts for these dirs
    let scan_partitions = ["system", "vendor", "product", "system_ext", "odm", "oem"];
    let mut module_file_entries: BTreeMap<String, Vec<FileEntry>> = BTreeMap::new();
    let mut module_partitions: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut processed_files: BTreeMap<String, HashSet<String>> = BTreeMap::new();

    for module_id in &ordered_modules {
        let module_dir = Path::new(&resolved_content_dir).join(module_id);
        if !module_dir.exists() {
            continue;
        }

        for partition in scan_partitions {
            let partition_path = module_dir.join(partition);
            if !partition_path.is_dir() {
                continue;
            }

            // jwalk replaces the old sequential recursive walk_dir
            // Parallel walking keeps large module trees from stalling inspection
            let files = walk_dir_parallel(&partition_path, &partition_path);
            for relative in files {
                // The first relative component is the logical sub-partition dir
                // Files in the partition root have no sub-dir component
                let virtual_path = format!("{partition}/{relative}");
                // Dedupe per module to avoid inflated counts from nested bind mounts
                // The same file can appear under /product and /product/media
                let processed = processed_files.entry(module_id.clone()).or_default();
                if !processed.insert(virtual_path.clone()) {
                    continue;
                }

                let logical = logical_partition(partition, &relative);
                let partition_list = module_partitions.entry(module_id.clone()).or_default();
                if !partition_list.contains(&logical) {
                    partition_list.push(logical);
                }

                module_file_entries.entry(module_id.clone()).or_default().push(FileEntry {
                    virtual_path,
                    source: partition_path.join(&relative),
                    target: PathBuf::from(format!("/{partition}")).join(&relative),
                });
            }
        }
    }

    // Track every provider for each virtual path to detect conflicts
    let mut providers_by_path: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (module_id, entries) in &module_file_entries {
        for entry in entries {
            let providers = providers_by_path.entry(entry.virtual_path.clone()).or_default();
            if !providers.contains(module_id) {
                providers.push(module_id.clone());
            }
        }
    }

    // Left-to-right lowerdir order means index 0 is the winner
    let mut ordered_by_path: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (virtual_path, providers) in &providers_by_path {
        let partition = virtual_path.split('/').next().unwrap_or("");
        ordered_by_path.insert(virtual_path.clone(), winner_order(partition, providers, &mount_result));
    }

    let mut partition_ready: BTreeMap<String, bool> = BTreeMap::new();
    let mut degraded_by_partition: BTreeMap<String, Vec<MountDegradation>> = BTreeMap::new();
    for state in &partition_states {
        let ready = match state.status.as_str() {
            "failed" => false,
            "ok" | "partial" => true,
            _ => state.mount_present,
        };
        partition_ready.insert(state.name.clone(), ready);
        if !state.degraded.is_empty() {
            degraded_by_partition.insert(state.name.clone(), state.degraded.clone());
        }
    }
    let mut modules: Vec<ModuleInfo> = ordered_modules
        .iter()
        .map(|module_id| {
            let entries = module_file_entries.remove(module_id).unwrap_or_default();
            let mut results = Vec::new();
            for entry in entries {
                let source = entry.source.display().to_string();
                let target = entry.target.display().to_string();
                let partition = entry.virtual_path.split('/').next().unwrap_or("");
                let mounted_modules = mount_result
                    .as_ref()
                    .and_then(|result| result.partitions.get(partition))
                    .map(|partition| partition.mounted_modules.as_slice());
                let participates = match mounted_modules {
                    Some(list) if !list.is_empty() => list.contains(module_id),
                    _ => true,
                };
                let degraded = degraded_by_partition
                    .get(partition)
                    .map(|list| list.iter().any(|item| path_within(&target, &item.path)))
                    .unwrap_or(false);
                let ordered = ordered_by_path.get(&entry.virtual_path).cloned().unwrap_or_default();
                let winner = ordered.first();
                let status = if degraded
                    || !partition_ready.get(partition).copied().unwrap_or(false)
                    || !participates
                {
                    "missing"
                } else if winner.map(String::as_str) != Some(module_id.as_str()) {
                    if fs::symlink_metadata(&entry.target).is_ok() {
                        "overridden"
                    } else {
                        "missing"
                    }
                } else if file_matches(&entry.source, &entry.target) {
                    "live"
                } else {
                    "missing"
                };

                results.push(FileResult {
                    source,
                    target,
                    status: status.to_string(),
                });
            }
            results.sort_by(|a, b| a.source.cmp(&b.source));
            let files_total = results.len();
            let files_live = results.iter().filter(|item| item.status == "live").count();
            let files_overridden = results.iter().filter(|item| item.status == "overridden").count();
            let files_missing = files_total - files_live - files_overridden;
            let healthy = files_live + files_overridden;
            let state = if files_total == 0 {
                "no overlay"
            } else if files_missing == 0 {
                "active"
            } else if healthy > 0 {
                "partial"
            } else {
                "failed"
            };
            let mut module_parts = module_partitions.get(module_id).cloned().unwrap_or_default();
            module_parts.sort();
            ModuleInfo {
                id: module_id.clone(),
                files: files_live,
                partitions: module_parts,
                state: state.to_string(),
                files_total,
                files_live,
                files_overridden,
                files_missing,
                file_results: results,
            }
        })
        .collect();
    modules.sort_by(|a, b| a.id.cmp(&b.id));

    let mut total_conflicted = 0;
    let mut conflicts: Vec<ConflictInfo> = Vec::new();
    for (file, providers) in &providers_by_path {
        let partition = file.split('/').next().unwrap_or("");
        if !partition_ready.get(partition).copied().unwrap_or(false) {
            continue;
        }
        let ordered = ordered_by_path.get(file).cloned().unwrap_or_else(|| providers.clone());
        if ordered.len() > 1 {
            total_conflicted += 1;
            conflicts.push(ConflictInfo {
                file: file.clone(),
                winner: ordered[0].clone(),
                ignored: ordered[1..].to_vec(),
            });
        }
    }
    conflicts.sort_by(|a, b| a.file.cmp(&b.file));
    if !is_desc {
        for state in &partition_states {
            if state.status == "ok" && state.error.is_none() && state.degraded.is_empty() {
                continue;
            }
            info!(
                target: "overlayfsx::inspect",
                "Partition /{}: {} modules={} failed={} degraded={}",
                state.name,
                state.status,
                state.mounted_modules.join(", "),
                state.failed_modules.iter().map(|item| item.id.as_str()).collect::<Vec<_>>().join(", "),
                state.degraded.iter().map(|item| item.path.as_str()).collect::<Vec<_>>().join(", ")
            );
            if let Some(err) = &state.error {
                info!(target: "overlayfsx::inspect", "Partition /{} error: {}", state.name, err);
            }
        }
        for conflict in &conflicts {
            info!(
                target: "overlayfsx::inspect",
                "Conflict /{}: winner {}, ignored {}",
                conflict.file,
                conflict.winner,
                conflict.ignored.join(", ")
            );
        }
    }

    let total_overlaid = modules.iter().map(|module| module.files_live).sum();
    let count_state = |state: &str| modules.iter().filter(|module| module.state == state).count();
    let active_count = count_state("active");
    let partial_count = count_state("partial");
    let failed_count = count_state("failed");
    let no_overlay_count = count_state("no overlay");
    if !is_desc {
        info!(
            target: "overlayfsx::inspect",
            "Inspect: {} active, {} partial, {} failed, {} no overlay, {} conflicts",
            active_count,
            partial_count,
            failed_count,
            no_overlay_count,
            conflicts.len()
        );
    }

    let stats = Stats {
        total_overlaid,
        total_conflicted,
        active: active_count,
        partial: partial_count,
        failed: failed_count,
        no_overlay: no_overlay_count,
    };

    // Output routing separates raw JSON, summary line, and human readable logs
    // Raw mode must stay compact for shell and WebUI parsers
    if is_raw {
        let result = InspectResult {
            status: "success".to_string(),
            partitions: display_partitions,
            modules,
            conflicts,
            stats,
            mount_status,
            partition_states,
        };
        println!("{}", serde_json::to_string(&result).unwrap());
    } else if is_desc {
        println!("{}", format_description(&stats, &mount_status));
    } else {
        for (index, module) in modules.iter().enumerate() {
            info!(
                target: "overlayfsx::inspect",
                "{}. {}   {} live / {} overridden / {} files   [{}]",
                index + 1,
                module.id,
                module.files_live,
                module.files_overridden,
                module.files_total,
                module.state.to_uppercase()
            );
        }

        if !conflicts.is_empty() {
            info!(target: "overlayfsx::inspect", "");
            info!(target: "overlayfsx::inspect", "[Conflicts]:");

            // Symlinks can make multiple paths point at the same underlying inode
            // Dedupe visually identical conflict lines caused by those symlinks
            let mut seen_signatures = HashSet::new();
            let mut display_lines = Vec::new();
            for conflict in &conflicts {
                let winner = &conflict.winner;
                let mut status_string = format!("[✅ {}]", winner);
                for loser in &conflict.ignored {
                    status_string.push_str(&format!(" [❌ {}]", loser));
                }
                let file_name = conflict.file.rsplit('/').next().unwrap_or(&conflict.file);
                let signature = format!("{} {}", file_name, status_string);
                if seen_signatures.insert(signature) {
                    display_lines.push((file_name.to_string(), status_string));
                }
            }

            let last_idx = display_lines.len().saturating_sub(1);
            for (i, (file_name, status_string)) in display_lines.iter().enumerate() {
                let branch = if i == last_idx { "└─" } else { "├─" };
                info!(
                    target: "overlayfsx::inspect",
                    "  {} {} {}",
                    branch, file_name, status_string
                );
            }
            total_conflicted = display_lines.len();
        }

        info!(target: "overlayfsx::inspect", "Live Files: {}", total_overlaid);
        info!(target: "overlayfsx::inspect", "Conflicted Files: {}", total_conflicted);
    }
    Ok(())
}
