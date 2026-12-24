// OverlayFS mount engine and policy CLI for the dual-directory layout
// Reads mount policy for disabled modules and auto or manual mount order
// Isolates failing modules during combined mounts and captures dmesg lines
// Verifies mounted lowerdirs via mountinfo and writes mount-result.json

use anyhow::{Context, Result, anyhow, bail};
use log::{debug, info, warn};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Once;

use procfs::process::Process;
use rustix::{fd::AsFd, fs::CWD, mount::*};

use crate::defs::{
    DISABLE_FILE_NAME, KSU_OVERLAY_SOURCE, MOUNT_RESULT_FILE, POLICY_FILE, SKIP_MOUNT_FILE_NAME,
    SYSTEM_RW_DIR,
};

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct MountModuleFailure {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub error: String,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct MountDegradation {
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub error: String,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct MountVerification {
    #[serde(default)]
    pub mount_present: bool,
    #[serde(default)]
    pub lowerdir_ok: bool,
    #[serde(default)]
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct MountPartitionResult {
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub mounted_modules: Vec<String>,
    #[serde(default)]
    pub failed_modules: Vec<MountModuleFailure>,
    #[serde(default)]
    pub degraded: Vec<MountDegradation>,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub verification: MountVerification,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct ModuleSkip {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub reason: String,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct MountPolicy {
    #[serde(default)]
    pub disabled_modules: Vec<String>,
    #[serde(default)]
    pub order_mode: String,
    #[serde(default)]
    pub module_priorities: BTreeMap<String, i64>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct LegacyPartitionPolicy {
    #[serde(default)]
    pub disabled_modules: Vec<String>,
    #[serde(default)]
    pub disabled_partitions: Vec<String>,
    #[serde(default)]
    pub order_mode: String,
    #[serde(default)]
    pub module_priorities: BTreeMap<String, i64>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct PlannedConflict {
    #[serde(default)]
    pub file: String,
    #[serde(default)]
    pub winner: String,
    #[serde(default)]
    pub ignored: Vec<String>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct PartitionPlan {
    #[serde(default)]
    pub lowerdir_order: Vec<String>,
    #[serde(default)]
    pub lowerdirs: Vec<String>,
    #[serde(default)]
    pub conflicts: Vec<PlannedConflict>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct MountPlan {
    #[serde(default)]
    pub modules: Vec<String>,
    #[serde(default)]
    pub skipped: Vec<ModuleSkip>,
    #[serde(default)]
    pub partitions: BTreeMap<String, PartitionPlan>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct MountResult {
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub partitions: BTreeMap<String, MountPartitionResult>,
    #[serde(default)]
    pub plan: MountPlan,
}

pub fn mount_overlayfs(
    lower_dirs: &[String],
    lowest: &str,
    upperdir: Option<PathBuf>,
    workdir: Option<PathBuf>,
    dest: impl AsRef<Path>,
) -> Result<()> {
    let lowerdir_config = lower_dirs
        .iter()
        .map(|s| s.as_ref())
        .chain(std::iter::once(lowest))
        .collect::<Vec<_>>()
        .join(":");

    info!(
        "Overlaying {} ({} lowerdirs)",
        dest.as_ref().display(),
        lower_dirs.len()
    );
    debug!(
        "Overlay details - lowerdir={}, upperdir={:?}, workdir={:?}",
        lowerdir_config, upperdir, workdir
    );

    let upperdir = upperdir
        .filter(|up| up.exists())
        .map(|e| e.display().to_string());
    let workdir = workdir
        .filter(|wd| wd.exists())
        .map(|e| e.display().to_string());

    let result = (|| {
        let fs = fsopen("overlay", FsOpenFlags::FSOPEN_CLOEXEC)?;
        let fs = fs.as_fd();
        fsconfig_set_string(fs, "lowerdir", &lowerdir_config)?;
        if let (Some(upperdir), Some(workdir)) = (&upperdir, &workdir) {
            fsconfig_set_string(fs, "upperdir", upperdir)?;
            fsconfig_set_string(fs, "workdir", workdir)?;
        }
        fsconfig_set_string(fs, "source", KSU_OVERLAY_SOURCE)?;
        fsconfig_create(fs)?;
        let mount = fsmount(fs, FsMountFlags::FSMOUNT_CLOEXEC, MountAttrFlags::empty())?;
        move_mount(
            mount.as_fd(),
            "",
            CWD,
            dest.as_ref(),
            MoveMountFlags::MOVE_MOUNT_F_EMPTY_PATH,
        )
    })();

    if let Err(e) = result {
        warn!("fsopen overlay rejected ({e:#}), falling back to legacy mount");
        let mut data = format!("lowerdir={lowerdir_config}");
        if let (Some(upperdir), Some(workdir)) = (upperdir, workdir) {
            data = format!("{data},upperdir={upperdir},workdir={workdir}");
        }
        mount(
            KSU_OVERLAY_SOURCE,
            dest.as_ref(),
            "overlay",
            MountFlags::empty(),
            data,
        )?;
    }
    Ok(())
}

pub fn bind_mount(from: impl AsRef<Path>, to: impl AsRef<Path>) -> Result<()> {
    debug!(
        "Bind mounting {} -> {}",
        from.as_ref().display(),
        to.as_ref().display()
    );
    let tree = open_tree(
        CWD,
        from.as_ref(),
        OpenTreeFlags::OPEN_TREE_CLOEXEC
            | OpenTreeFlags::OPEN_TREE_CLONE
            | OpenTreeFlags::AT_RECURSIVE,
    )?;
    move_mount(
        tree.as_fd(),
        "",
        CWD,
        to.as_ref(),
        MoveMountFlags::MOVE_MOUNT_F_EMPTY_PATH,
    )?;
    Ok(())
}

fn mount_overlay_child(
    mount_point: &str,
    relative: &String,
    module_roots: &Vec<String>,
    stock_root: &String,
) -> Result<Option<MountDegradation>> {
    if !module_roots
        .iter()
        .any(|lower| Path::new(&format!("{lower}{relative}")).exists())
    {
        bind_mount(stock_root, mount_point)?;
        return Ok(None);
    }
    if !Path::new(&stock_root).is_dir() {
        return Ok(None);
    }
    let mut lower_dirs: Vec<String> = vec![];
    for lower in module_roots {
        let lower_dir = format!("{lower}{relative}");
        let path = Path::new(&lower_dir);
        if path.is_dir() {
            lower_dirs.push(lower_dir);
        } else if path.exists() {
            // The stock root has been explicitly blocked/shadowed by this file
            return Ok(None);
        }
    }
    if lower_dirs.is_empty() {
        return Ok(None);
    }

    if let Err(e) = mount_overlayfs(&lower_dirs, stock_root, None, None, mount_point) {
        warn!("Overlay rejected for child {} ({e:#}), falling back to bind mount", mount_point);
        let error = format!("{e:#}");
        bind_mount(stock_root, mount_point)?;
        return Ok(Some(MountDegradation {
            path: mount_point.to_string(),
            error,
        }));
    }
    Ok(None)
}

pub fn mount_overlay(
    root: &String,
    module_roots: &Vec<String>,
    workdir: Option<PathBuf>,
    upperdir: Option<PathBuf>,
) -> Result<Vec<MountDegradation>> {
    debug!("Mount overlay requested for {root}");
    std::env::set_current_dir(root).with_context(|| format!("failed to chdir to {root}"))?;
    let stock_root = ".";

    // Map existing child mounts before throwing the master overlay to prevent shadowing OS mounts
    let mounts = Process::myself()?
        .mountinfo()
        .with_context(|| "get mountinfo")?;
    let mut mount_seq = mounts
        .0
        .iter()
        .filter(|m| {
            m.mount_point.starts_with(root) && !Path::new(&root).starts_with(&m.mount_point)
        })
        .map(|m| m.mount_point.to_str())
        .collect::<Vec<_>>();
    mount_seq.sort();
    mount_seq.dedup();

    mount_overlayfs(module_roots, root, upperdir, workdir, root)
        .with_context(|| "mount overlayfsx for root failed")?;

    let mut degraded = Vec::new();
    for mount_point in mount_seq.iter() {
        let Some(mount_point) = mount_point else {
            continue;
        };
        let relative = mount_point.replacen(root, "", 1);
        let stock_root: String = format!("{stock_root}{relative}");
        if !Path::new(&stock_root).exists() {
            continue;
        }
        match mount_overlay_child(mount_point, &relative, module_roots, &stock_root) {
            Ok(Some(entry)) => degraded.push(entry),
            Ok(None) => {}
            Err(e) => {
                warn!("Failed to mount overlay for child {mount_point}: {e:#}, reverting");
                umount_dir(root).with_context(|| format!("failed to revert {root}"))?;
                bail!(e);
            }
        }
    }
    Ok(degraded)
}

pub fn umount_dir(src: impl AsRef<Path>) -> Result<()> {
    unmount(src.as_ref(), UnmountFlags::empty())
        .with_context(|| format!("Failed to umount {}", src.as_ref().display()))?;
    Ok(())
}

fn log_boot_capabilities(content_dir: &str) {
    let mountinfo = Process::myself().and_then(|p| p.mountinfo());
    if let Err(e) = &mountinfo {
        warn!("Mountinfo availability: unavailable ({e})");
    }

    let content_path = Path::new(content_dir);
    let exists = content_path.exists();
    let target = content_path.canonicalize().unwrap_or_else(|_| content_path.to_path_buf());
    let mounted = mountinfo.as_ref().ok().and_then(|mi| {
        Some(mi.0.iter().any(|m| {
            let mount_point = m.mount_point.canonicalize().unwrap_or_else(|_| m.mount_point.clone());
            mount_point == target
        }))
    });
    if matches!(mounted, Some(false) | None) {
        let state = match mounted {
            Some(false) => "not mounted",
            _ => "unknown",
        };
        debug!("Image mount state: {state} at {} (exists={})", content_dir, exists);
    }
}

fn mount_partition(partition_name: &str, lowerdir: &Vec<String>) -> Result<Vec<MountDegradation>> {
    if lowerdir.is_empty() {
        debug!("Partition: {} has no module overlays, skipping", partition_name);
        return Ok(Vec::new());
    }

    let partition = format!("/{partition_name}");

    // Bypass partitions that are just symlinks to avoid duplicate overlays
    if Path::new(&partition).read_link().is_ok() {
        debug!("Partition: {} is a symlink, skipping", partition);
        return Ok(Vec::new());
    }

    let mut workdir = None;
    let mut upperdir = None;
    let system_rw_dir = Path::new(SYSTEM_RW_DIR);
    if system_rw_dir.exists() {
        workdir = Some(system_rw_dir.join(partition_name).join("workdir"));
        upperdir = Some(system_rw_dir.join(partition_name).join("upperdir"));
    }

    mount_overlay(&partition, lowerdir, workdir, upperdir)
}

#[derive(Debug, Clone, Default)]
struct ModuleScan {
    enabled: Vec<String>,
    skipped: Vec<ModuleSkip>,
}

fn policy_file_path() -> String {
    std::env::var("OVERLAYFSX_POLICY_FILE").unwrap_or_else(|_| POLICY_FILE.to_string())
}

fn valid_policy_id(value: &str) -> bool {
    let mut chars = value.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !first.is_ascii_alphanumeric() {
        return false;
    }
    if value.len() > 64 || value.contains("..") {
        return false;
    }
    value
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-')
}

fn normalize_policy(policy: &mut MountPolicy) -> Result<()> {
    let mode = policy.order_mode.trim().to_ascii_lowercase();
    policy.order_mode = if mode.is_empty() { "auto".to_string() } else { mode };
    if policy.order_mode != "auto" && policy.order_mode != "manual" {
        bail!("invalid order_mode: {}", policy.order_mode);
    }

    let mut modules = Vec::new();
    for id in &policy.disabled_modules {
        let id = id.trim();
        if id.is_empty() {
            continue;
        }
        if !valid_policy_id(id) {
            bail!("invalid module id: {id}");
        }
        if !modules.iter().any(|v: &String| v == id) {
            modules.push(id.to_string());
        }
    }
    policy.disabled_modules = modules;

    let mut priorities = BTreeMap::new();
    for (id, value) in &policy.module_priorities {
        if !valid_policy_id(id) {
            bail!("invalid priority module id: {id}");
        }
        if *value < 1 || *value > 9999 {
            bail!("invalid priority for {id}: {value}");
        }
        priorities.insert(id.clone(), *value);
    }
    policy.module_priorities = priorities;
    Ok(())
}

fn policy_needs_rewrite(data: &str, policy: &MountPolicy) -> bool {
    match serde_json::to_string_pretty(policy) {
        Ok(canonical) => data != canonical + "\n",
        Err(_) => false,
    }
}

fn rewrite_invalid_policy(path: &str, reason: &str) -> MountPolicy {
    warn!(target: "overlayfsx::mount", "Policy ignored (invalid): {reason}");
    let mut fallback = MountPolicy::default();
    if let Err(write_err) = save_policy_file(&mut fallback) {
        warn!(target: "overlayfsx::mount", "Failed to rewrite invalid policy: {write_err}");
    } else {
        info!(target: "overlayfsx::mount", "Rewrote invalid policy: {path}");
    }
    fallback
}

fn read_mount_policy() -> MountPolicy {
    let path = policy_file_path();
    let data = match std::fs::read_to_string(&path) {
        Ok(v) => v,
        Err(_) => return MountPolicy::default(),
    };
    if data.trim().is_empty() {
        if data.is_empty() {
            return MountPolicy::default();
        }
        return rewrite_invalid_policy(&path, "empty file");
    }
    match parse_policy_json(&data) {
        Ok(mut policy) => {
            if let Err(e) = normalize_policy(&mut policy) {
                return rewrite_invalid_policy(&path, &e.to_string());
            }
            if policy_needs_rewrite(&data, &policy) {
                if let Err(e) = save_policy_file(&mut policy) {
                    warn!(target: "overlayfsx::mount", "Failed to rewrite policy: {e}");
                } else {
                    info!(target: "overlayfsx::mount", "Rewrote policy to current format: {path}");
                }
            }
            info!(target: "overlayfsx::mount", "Policy loaded: {}", path);
            policy
        }
        Err(e) => rewrite_invalid_policy(&path, &format!("invalid JSON: {e}")),
    }
}

fn parse_policy_json(data: &str) -> Result<MountPolicy> {
    match serde_json::from_str::<MountPolicy>(data) {
        Ok(policy) => Ok(policy),
        Err(_) => {
            let legacy = serde_json::from_str::<LegacyPartitionPolicy>(data)?;
            Ok(MountPolicy {
                disabled_modules: legacy.disabled_modules,
                order_mode: legacy.order_mode,
                module_priorities: legacy.module_priorities,
            })
        }
    }
}

fn load_policy_file() -> Result<MountPolicy> {
    let path = policy_file_path();
    let data = match std::fs::read_to_string(&path) {
        Ok(v) => v,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(e).with_context(|| format!("failed to read policy: {path}")),
    };
    if data.trim().is_empty() {
        if data.is_empty() {
            return Ok(MountPolicy::default());
        }
        let mut fallback = MountPolicy::default();
        save_policy_file(&mut fallback)?;
        info!(target: "overlayfsx::mount", "Rewrote invalid policy: {path}");
        return Ok(fallback);
    }
    let mut policy = match parse_policy_json(&data) {
        Ok(policy) => policy,
        Err(e) => {
            warn!(target: "overlayfsx::mount", "Policy ignored (invalid JSON): {e}");
            let mut fallback = MountPolicy::default();
            save_policy_file(&mut fallback)?;
            info!(target: "overlayfsx::mount", "Rewrote invalid policy: {path}");
            return Ok(fallback);
        }
    };
    if let Err(e) = normalize_policy(&mut policy) {
        warn!(target: "overlayfsx::mount", "Policy ignored (invalid): {e}");
        let mut fallback = MountPolicy::default();
        save_policy_file(&mut fallback)?;
        info!(target: "overlayfsx::mount", "Rewrote invalid policy: {path}");
        return Ok(fallback);
    }
    if policy.order_mode.is_empty() {
        policy.order_mode = "auto".to_string();
    }
    if policy_needs_rewrite(&data, &policy) {
        save_policy_file(&mut policy)?;
        info!(target: "overlayfsx::mount", "Rewrote policy to current format: {path}");
    }
    Ok(policy)
}

fn save_policy_file(policy: &mut MountPolicy) -> Result<()> {
    normalize_policy(policy)?;
    let path = policy_file_path();
    if let Some(parent) = Path::new(&path).parent() {
        std::fs::create_dir_all(parent).with_context(|| format!("failed to create policy dir: {}", parent.display()))?;
    }
    let data = serde_json::to_string_pretty(policy)? + "\n";
    std::fs::write(&path, data).with_context(|| format!("failed to write policy: {path}"))?;
    Ok(())
}

pub fn run_policy(args: &[String]) -> Result<()> {
    match args.first().map(String::as_str) {
        Some("show") => {
            let raw = args.get(1).map(String::as_str) == Some("--raw");
            if args.len() > 2 || (args.len() == 2 && !raw) {
                bail!("usage: overlayfsx policy show [--raw]");
            }
            let policy = load_policy_file()?;
            if raw {
                println!("{}", serde_json::to_string(&policy)?);
            } else {
                println!("{}", serde_json::to_string_pretty(&policy)?);
            }
            Ok(())
        }
        Some("import") => {
            if args.len() != 1 {
                bail!("usage: overlayfsx policy import < policy.json");
            }
            let mut data = String::new();
            use std::io::Read;
            std::io::stdin().read_to_string(&mut data).context("failed to read policy from stdin")?;
            let mut policy = parse_policy_json(&data).context("invalid policy JSON")?;
            save_policy_file(&mut policy)?;
            println!("policy imported");
            Ok(())
        }
        Some("set-order") => {
            let mode = args.get(1).map(String::as_str).ok_or_else(|| anyhow!("usage: overlayfsx policy set-order auto|manual"))?;
            if args.len() != 2 {
                bail!("usage: overlayfsx policy set-order auto|manual");
            }
            let mut policy = load_policy_file()?;
            policy.order_mode = mode.to_string();
            save_policy_file(&mut policy)?;
            println!("order_mode={}", policy.order_mode);
            Ok(())
        }
        Some("set-priority") => {
            let id = args.get(1).map(String::as_str).ok_or_else(|| anyhow!("usage: overlayfsx policy set-priority <module_id> <n>"))?;
            let value = args.get(2).map(String::as_str).ok_or_else(|| anyhow!("usage: overlayfsx policy set-priority <module_id> <n>"))?;
            if args.len() != 3 {
                bail!("usage: overlayfsx policy set-priority <module_id> <n>");
            }
            if !valid_policy_id(id) {
                bail!("invalid module id: {id}");
            }
            let n: i64 = value.parse().with_context(|| format!("invalid priority: {value}"))?;
            let mut policy = load_policy_file()?;
            policy.module_priorities.insert(id.to_string(), n);
            save_policy_file(&mut policy)?;
            println!("{id}={n}");
            Ok(())
        }
        Some("clear-priority") => {
            let id = args.get(1).map(String::as_str).ok_or_else(|| anyhow!("usage: overlayfsx policy clear-priority <module_id>"))?;
            if args.len() != 2 {
                bail!("usage: overlayfsx policy clear-priority <module_id>");
            }
            if !valid_policy_id(id) {
                bail!("invalid module id: {id}");
            }
            let mut policy = load_policy_file()?;
            policy.module_priorities.remove(id);
            save_policy_file(&mut policy)?;
            println!("cleared {id}");
            Ok(())
        }
        Some("disable-module") => {
            let id = args.get(1).map(String::as_str).ok_or_else(|| anyhow!("usage: overlayfsx policy disable-module <module_id>"))?;
            if args.len() != 2 {
                bail!("usage: overlayfsx policy disable-module <module_id>");
            }
            if !valid_policy_id(id) {
                bail!("invalid module id: {id}");
            }
            let mut policy = load_policy_file()?;
            if !policy.disabled_modules.iter().any(|v| v == id) {
                policy.disabled_modules.push(id.to_string());
            }
            save_policy_file(&mut policy)?;
            println!("disabled module {id}");
            Ok(())
        }
        Some("enable-module") => {
            let id = args.get(1).map(String::as_str).ok_or_else(|| anyhow!("usage: overlayfsx policy enable-module <module_id>"))?;
            if args.len() != 2 {
                bail!("usage: overlayfsx policy enable-module <module_id>");
            }
            if !valid_policy_id(id) {
                bail!("invalid module id: {id}");
            }
            let mut policy = load_policy_file()?;
            policy.disabled_modules.retain(|v| v != id);
            save_policy_file(&mut policy)?;
            println!("enabled module {id}");
            Ok(())
        }
        _ => bail!("usage: overlayfsx policy <show|import|set-order|set-priority|clear-priority|disable-module|enable-module> ..."),
    }
}

fn cmp_module_id(a: &str, b: &str) -> std::cmp::Ordering {
    a.to_ascii_lowercase()
        .cmp(&b.to_ascii_lowercase())
        .then_with(|| a.cmp(b))
}

fn sort_enabled_modules(enabled: &mut Vec<String>, policy: &MountPolicy) {
    enabled.sort_by(|a, b| cmp_module_id(a, b));
    if !policy.order_mode.trim().eq_ignore_ascii_case("manual") {
        return;
    }
    let unpinned: Vec<String> = enabled
        .iter()
        .filter(|id| !policy.module_priorities.get(*id).copied().is_some_and(|v| v > 0))
        .cloned()
        .collect();
    let mut pinned: Vec<(i64, String)> = enabled
        .iter()
        .filter_map(|id| {
            policy
                .module_priorities
                .get(id)
                .copied()
                .filter(|v| *v > 0)
                .map(|p| (p, id.clone()))
        })
        .collect();
    pinned.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| cmp_module_id(&a.1, &b.1)));

    let total = enabled.len();
    let mut slots: Vec<Option<String>> = vec![None; total];
    for (priority, id) in pinned {
        let mut idx = ((priority - 1).max(0) as usize).min(total.saturating_sub(1));
        if slots[idx].is_some() {
            if let Some(pos) = (idx + 1..total).find(|i| slots[*i].is_none()) {
                idx = pos;
            } else if let Some(pos) = (0..idx).rev().find(|i| slots[*i].is_none()) {
                idx = pos;
            }
        }
        if total > 0 {
            slots[idx] = Some(id);
        }
    }
    let mut unpinned_iter = unpinned.into_iter();
    for slot in &mut slots {
        if slot.is_none() {
            *slot = unpinned_iter.next();
        }
    }
    *enabled = slots.into_iter().flatten().collect();
}

fn module_version_label(metadata_dir: &str, module_id: &str) -> String {
    let prop_path = Path::new(metadata_dir).join(module_id).join("module.prop");
    let data = match std::fs::read_to_string(prop_path) {
        Ok(data) => data,
        Err(_) => return "version unknown".to_string(),
    };

    let mut version = None;
    let mut version_code = None;
    for line in data.lines() {
        let line = line.trim();
        if let Some(value) = line.strip_prefix("version=") {
            if !value.is_empty() {
                version = Some(value.to_string());
            }
        } else if let Some(value) = line.strip_prefix("versionCode=") {
            if !value.is_empty() {
                version_code = Some(value.to_string());
            }
        }
    }

    match (version, version_code) {
        (Some(version), Some(code)) => format!("v:{version}, code:{code}"),
        (Some(version), None) => format!("v:{version}"),
        (None, Some(code)) => format!("code:{code}"),
        (None, None) => "version unknown".to_string(),
    }
}

fn collect_module_scan_with_policy(metadata_dir: &str, policy: &MountPolicy) -> Result<ModuleScan> {
    let dir = std::fs::read_dir(metadata_dir)
        .with_context(|| format!("Failed to read metadata directory: {}", metadata_dir))?;

    let mut enabled = Vec::new();
    let mut skipped = Vec::new();

    for entry in dir.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }

        let module_id = match entry.file_name().to_str() {
            Some(id) => id.to_string(),
            None => continue,
        };

        if policy.disabled_modules.iter().any(|id| id == &module_id) {
            debug!("Module {} disabled by policy, skipping", module_id);
            skipped.push(ModuleSkip { id: module_id, reason: "policy_disabled".to_string() });
            continue;
        }

        if path.join(DISABLE_FILE_NAME).exists() {
            debug!("Module {} is disabled, skipping", module_id);
            skipped.push(ModuleSkip { id: module_id, reason: "disabled".to_string() });
            continue;
        }

        if path.join(SKIP_MOUNT_FILE_NAME).exists() {
            debug!("Module {} has skip_mount, skipping", module_id);
            skipped.push(ModuleSkip { id: module_id, reason: "skip_mount".to_string() });
            continue;
        }

        if !path.join("module.prop").exists() && !path.eq(Path::new(SYSTEM_RW_DIR)) {
            debug!("Module {} has no module.prop, skipping", module_id);
            skipped.push(ModuleSkip { id: module_id, reason: "missing_module_prop".to_string() });
            continue;
        }

        enabled.push(module_id);
    }

    sort_enabled_modules(&mut enabled, policy);
    skipped.sort_by(|a, b| a.id.cmp(&b.id).then(a.reason.cmp(&b.reason)));
    Ok(ModuleScan { enabled, skipped })
}

// Exposed so inspect.rs can run the exact same active status checks as the mounting system
pub fn collect_enabled_modules(metadata_dir: &str) -> Result<Vec<String>> {
    let policy = read_mount_policy();
    Ok(collect_module_scan_with_policy(metadata_dir, &policy)?.enabled)
}

fn errno_name(code: i32) -> String {
    match code {
        1 => "EPERM",
        2 => "ENOENT",
        5 => "EIO",
        9 => "EBADF",
        12 => "ENOMEM",
        13 => "EACCES",
        16 => "EBUSY",
        17 => "EEXIST",
        19 => "ENODEV",
        20 => "ENOTDIR",
        21 => "EISDIR",
        22 => "EINVAL",
        23 => "ENFILE",
        24 => "EMFILE",
        28 => "ENOSPC",
        30 => "EROFS",
        39 => "ENOTEMPTY",
        95 => "EOPNOTSUPP",
        _ => return format!("errno {code}"),
    }
    .to_string()
}

fn errno_label(text: &str) -> String {
    if let Some(start) = text.rfind("(os error ") {
        let tail = &text[start + 10..];
        if let Some(end) = tail.find(')') {
            if let Ok(code) = tail[..end].parse::<i32>() {
                return errno_name(code);
            }
        }
    }
    text.lines().next().unwrap_or("error").trim().to_string()
}

fn capture_dmesg() {
    static CAPTURED: Once = Once::new();

    CAPTURED.call_once(|| {
        match std::process::Command::new("dmesg")
            .arg("--color=never")
            .output()
        {
            Ok(output) if output.status.success() => {
                let text = String::from_utf8_lossy(&output.stdout);
                let lines = text
                    .lines()
                    .filter(|line| line.to_ascii_lowercase().contains("overlay"))
                    .collect::<Vec<_>>();
                if lines.is_empty() {
                    warn!("dmesg overlay: no overlay lines");
                    return;
                }
                for line in lines.iter().rev().take(20).rev() {
                    warn!("dmesg overlay: {}", line.trim());
                }
            }
            Ok(output) => warn!(
                "dmesg failed: {}",
                String::from_utf8_lossy(&output.stderr).trim()
            ),
            Err(e) => warn!("dmesg unavailable: {e}"),
        }
    });
}

fn partition_is_symlink(partition_name: &str) -> bool {
    Path::new(&format!("/{partition_name}")).read_link().is_ok()
}

fn lowerdir_values(entries: &[(String, String)]) -> Vec<String> {
    entries
        .iter()
        .map(|(_, lowerdir)| lowerdir.clone())
        .collect()
}

fn expected_lowerdirs_for_modules(plan: &PartitionPlan, mounted_modules: &[String]) -> Vec<String> {
    let mut expected = Vec::new();
    for module_id in mounted_modules {
        if let Some(index) = plan.lowerdir_order.iter().position(|id| id == module_id) {
            if let Some(lowerdir) = plan.lowerdirs.get(index) {
                expected.push(lowerdir.clone());
            }
        }
    }
    expected
}

pub fn file_matches(source: &std::path::Path, target: &std::path::Path) -> bool {
    let Ok(source_meta) = std::fs::symlink_metadata(source) else {
        return false;
    };
    let Ok(target_meta) = std::fs::symlink_metadata(target) else {
        return false;
    };
    if source_meta.len() != target_meta.len() {
        return false;
    }
    let source_type = source_meta.file_type();
    let target_type = target_meta.file_type();
    if source_type.is_file() != target_type.is_file()
        || source_type.is_dir() != target_type.is_dir()
        || source_type.is_symlink() != target_type.is_symlink()
    {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        source_meta.mode() & 0o7777 == target_meta.mode() & 0o7777
            && source_meta.mtime() == target_meta.mtime()
            && source_meta.mtime_nsec() == target_meta.mtime_nsec()
    }
    #[cfg(not(unix))]
    {
        source_meta.modified().ok() == target_meta.modified().ok()
    }
}

fn mountinfo_lowerdir(mountinfo: &str, mount_point: &str) -> Option<String> {
    for line in mountinfo.lines() {
        let Some((left, right)) = line.split_once(" - ") else {
            continue;
        };
        let left_fields: Vec<&str> = left.split_whitespace().collect();
        if left_fields.len() < 5 {
            continue;
        }
        let mp = left_fields[4];
        if mp != mount_point {
            continue;
        }
        let right_fields: Vec<&str> = right.splitn(3, ' ').collect();
        if right_fields.len() < 3 {
            continue;
        }
        let fstype = right_fields[0];
        if fstype != "overlay" {
            continue;
        }
        let options = right_fields[2];
        for opt in options.split(',') {
            if let Some(value) = opt.strip_prefix("lowerdir=") {
                return Some(value.to_string());
            }
        }
    }
    None
}

fn verify_partition_mount(
    name: &str,
    partition: &MountPartitionResult,
    plan: &PartitionPlan,
    mountinfo: &str,
) -> MountVerification {
    let root = format!("/{name}");
    let mut verification = MountVerification {
        mount_present: false,
        lowerdir_ok: false,
        errors: Vec::new(),
    };

    let actual = mountinfo_lowerdir(mountinfo, &root);
    verification.mount_present = actual.is_some();
    if !verification.mount_present {
        verification.errors.push(format!("missing overlay mount at {root}"));
        return verification;
    }

    let expected = expected_lowerdirs_for_modules(plan, &partition.mounted_modules);
    if expected.is_empty() {
        verification.errors.push("no expected lowerdir entries for mounted modules".to_string());
        return verification;
    }

    let actual = actual.unwrap_or_default();
    let actual_parts: Vec<&str> = actual.split(':').collect();
    let mut cursor = 0usize;
    let mut missing = Vec::new();
    for lowerdir in &expected {
        if let Some(pos) = actual_parts[cursor..].iter().position(|v| v == lowerdir) {
            cursor += pos + 1;
        } else {
            missing.push(lowerdir.clone());
        }
    }

    if missing.is_empty() {
        verification.lowerdir_ok = true;
    } else {
        verification.errors.push(format!("missing lowerdir entries: {}", missing.join(", ")));
    }

    verification
}

fn plan_partition_conflicts(partition_name: &str, entries: &[(String, String)]) -> Vec<PlannedConflict> {
    if entries.len() < 2 {
        return Vec::new();
    }
    let mut providers_by_path: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (module_id, lowerdir) in entries {
        let base = Path::new(lowerdir);
        if !base.is_dir() {
            continue;
        }
        for entry in jwalk::WalkDir::new(base).into_iter().filter_map(|e| e.ok()) {
            if !entry.file_type().is_file() {
                continue;
            }
            let rel = match entry.path().strip_prefix(base) {
                Ok(v) => v.display().to_string(),
                Err(_) => continue,
            };
            let virtual_path = format!("{partition_name}/{rel}");
            let providers = providers_by_path.entry(virtual_path).or_default();
            if !providers.contains(module_id) {
                providers.push(module_id.clone());
            }
        }
    }
    let mut conflicts = Vec::new();
    for (file, providers) in providers_by_path {
        if providers.len() > 1 {
            conflicts.push(PlannedConflict {
                file,
                winner: providers[0].clone(),
                ignored: providers[1..].to_vec(),
            });
        }
    }
    conflicts.sort_by(|a, b| a.file.cmp(&b.file));
    conflicts
}

fn test_module_lowerdir(partition_name: &str, lowerdir: &str) -> Result<()> {
    let test_dir = PathBuf::from(format!(
        "/data/adb/overlayfsx/mount-check-{partition_name}"
    ));
    std::fs::create_dir_all(&test_dir)
        .with_context(|| format!("failed to create test mount dir {}", test_dir.display()))?;
    let stock_root = format!("/{partition_name}");
    let result = mount_overlayfs(&[lowerdir.to_string()], &stock_root, None, None, &test_dir);
    let unmount_result = if result.is_ok() {
        umount_dir(&test_dir)
            .with_context(|| format!("failed to unmount test overlay {}", test_dir.display()))
    } else {
        Ok(())
    };
    let _ = std::fs::remove_dir(&test_dir);
    unmount_result?;
    result
}

fn log_combined_failure(
    partition_name: &str,
    lowerdirs: &[String],
    entries: &[(String, String)],
    error: &anyhow::Error,
) {
    let total_length = lowerdirs.iter().map(String::len).sum::<usize>();
    let modules = entries
        .iter()
        .map(|(id, _)| id.as_str())
        .collect::<Vec<_>>()
        .join(", ");
    warn!("mount {partition_name} failed: {error:#}");
    warn!(
        "mount {partition_name}: lowerdir_count={} lowerdir_length={}",
        lowerdirs.len(),
        total_length
    );
    warn!("mount {partition_name} affected modules: {modules}");
    capture_dmesg();
}

fn log_isolation_result(
    partition_name: &str,
    working: &[(String, String)],
    failures: &[MountModuleFailure],
) {
    let failed = if failures.is_empty() {
        "combined failed (unknown)".to_string()
    } else {
        failures
            .iter()
            .map(|failure| {
                format!(
                    "{} failed ({})",
                    failure.id,
                    errno_label(&failure.error)
                )
            })
            .collect::<Vec<_>>()
            .join(", ")
    };
    let mounted = if working.is_empty() {
        "none".to_string()
    } else {
        working
            .iter()
            .map(|(id, _)| id.as_str())
            .collect::<Vec<_>>()
            .join(", ")
    };
    warn!("mount {partition_name}: {failed}, mounted: {mounted}");
}

fn write_mount_result(result: &MountResult) {
    if let Some(parent) = Path::new(MOUNT_RESULT_FILE).parent() {
        if let Err(e) = std::fs::create_dir_all(parent) {
            warn!("failed to create mount result dir: {e}");
            return;
        }
    }
    match serde_json::to_string(result) {
        Ok(json) => {
            if let Err(e) = std::fs::write(MOUNT_RESULT_FILE, json) {
                warn!("failed to write mount result: {e}");
            }
        }
        Err(e) => warn!("failed to encode mount result: {e}"),
    }
}

fn mount_partition_isolated(
    partition_name: &str,
    entries: &[(String, String)],
) -> MountPartitionResult {
    let mut result = MountPartitionResult {
        status: "skipped".to_string(),
        ..Default::default()
    };
    if entries.is_empty() || partition_is_symlink(partition_name) {
        return result;
    }

    let lowerdirs = lowerdir_values(entries);
    info!(
        target: "overlayfsx::mount",
        "Mounting /{}: [{}]",
        partition_name,
        entries.iter().map(|(id, _)| id.as_str()).collect::<Vec<_>>().join(", ")
    );
    match mount_partition(partition_name, &lowerdirs) {
        Ok(degraded) => {
            result.degraded = degraded;
            result.status = (if result.degraded.is_empty() { "ok" } else { "partial" }).to_string();
            result.mounted_modules = entries
                .iter()
                .map(|(id, _)| id.clone())
                .collect();
            return result;
        }
        Err(e) => {
            log_combined_failure(partition_name, &lowerdirs, entries, &e);
            let mut working = Vec::new();
            let mut failures = Vec::new();

            for (id, lowerdir) in entries {
                match test_module_lowerdir(partition_name, lowerdir) {
                    Ok(()) => working.push((id.clone(), lowerdir.clone())),
                    Err(test_error) => failures.push(MountModuleFailure {
                        id: id.clone(),
                        error: format!("{test_error:#}"),
                    }),
                }
            }

            let attributed = !failures.is_empty();
            log_isolation_result(partition_name, &working, &failures);
            result.failed_modules = failures;
            result.error = Some(format!("{e:#}"));

            if working.is_empty() {
                result.status = "failed".to_string();
                return result;
            }

            let working_lowerdirs = lowerdir_values(&working);
            match mount_partition(partition_name, &working_lowerdirs) {
                Ok(degraded) => {
                    result.degraded = degraded;
                    result.status = "partial".to_string();
                    if attributed {
                        result.error = None;
                    }
                    result.mounted_modules = working
                        .iter()
                        .map(|(id, _)| id.clone())
                        .collect();
                }
                Err(retry_error) => {
                    capture_dmesg();
                    warn!("mount {partition_name} retry failed: {retry_error:#}");
                    result.status = "failed".to_string();
                    result.error = Some(format!("{retry_error:#}"));
                    if attributed {
                        for (id, _) in working {
                            result.failed_modules.push(MountModuleFailure {
                                id,
                                error: format!("{retry_error:#}"),
                            });
                        }
                    }
                }
            }
            return result;
        }
    }
}

/// Architecture:
/// - metadata_dir: Stores module.prop, disable, skip_mount flags (Stock Magisk/KSU dir)
/// - content_dir: Stores the actual modified partition files injected via ext4 image
pub fn mount_modules_systemlessly(metadata_dir: &str, content_dir: &str) -> Result<()> {
    debug!("  Metadata: {}", metadata_dir);
    debug!("  Content: {}", content_dir);
    log_boot_capabilities(content_dir);

    let policy = read_mount_policy();
    let scan = collect_module_scan_with_policy(metadata_dir, &policy)?;
    let enabled_modules = scan.enabled.clone();
    info!(
        target: "overlayfsx::mount",
        "Scan: {} enabled, {} skipped",
        enabled_modules.len(),
        scan.skipped.len()
    );
    for skipped in &scan.skipped {
        info!(
            target: "overlayfsx::mount",
            "Skipped {}: {}",
            skipped.id,
            skipped.reason
        );
    }

    let all_partitions = ["system", "vendor", "product", "system_ext", "odm", "oem"];
    let ordered_names = all_partitions.to_vec();
    let partitions: Vec<&str> = ordered_names.iter().copied().filter(|n| *n != "system").collect();

    let mut module_entries: BTreeMap<String, Vec<(String, String)>> = BTreeMap::new();
    for name in &ordered_names {
        module_entries.insert((*name).to_string(), Vec::new());
    }

    if enabled_modules.is_empty() {
        let mut plan_partitions = BTreeMap::new();
        for name in &ordered_names {
            plan_partitions.insert((*name).to_string(), PartitionPlan::default());
        }
        write_mount_result(&MountResult {
            status: "ok".to_string(),
            partitions: BTreeMap::new(),
            plan: MountPlan {
                modules: enabled_modules,
                skipped: scan.skipped,
                partitions: plan_partitions,
            },
        });
        return Ok(());
    }

    for module_id in &enabled_modules {
        let version_label = module_version_label(metadata_dir, module_id);
        let module_content_path = Path::new(content_dir).join(module_id);

        if !module_content_path.exists() {
            info!("Module {} ({}): active (No overlay partitions)", module_id, version_label);
            continue;
        }

        let mut provided_parts = Vec::new();

        let system_path = module_content_path.join("system");
        if system_path.is_dir() {
            if let Some(entries) = module_entries.get_mut("system") {
                entries.push((
                    module_id.clone(),
                    system_path.display().to_string(),
                ));
            }
            provided_parts.push("system");
        }

        for &part in &partitions {
            let part_path = module_content_path.join(part);
            if part_path.is_dir() {
                if let Some(entries) = module_entries.get_mut(part) {
                    entries.push((module_id.clone(), part_path.display().to_string()));
                }
                provided_parts.push(part);
            }
        }

        if !provided_parts.is_empty() {
            info!(
                "Module {} ({}): overlays [{}]",
                module_id,
                version_label,
                provided_parts.join(", ")
            );
        } else {
            info!("Module {} ({}): active (No overlay partitions)", module_id, version_label);
        }
    }

    let mut plan_partitions = BTreeMap::new();
    for name in &ordered_names {
        let entries = module_entries.get(*name).map(Vec::as_slice).unwrap_or(&[]);
        let conflicts = plan_partition_conflicts(name, entries);
        plan_partitions.insert(
            (*name).to_string(),
            PartitionPlan {
                lowerdir_order: entries.iter().map(|(id, _)| id.clone()).collect(),
                lowerdirs: lowerdir_values(entries),
                conflicts,
            },
        );
    }
    let plan = MountPlan {
        modules: enabled_modules.clone(),
        skipped: scan.skipped,
        partitions: plan_partitions,
    };
    for (_, partition) in &plan.partitions {
        for conflict in &partition.conflicts {
            warn!(
                target: "overlayfsx::mount",
                "Conflict /{}: winner {}, ignored {}",
                conflict.file,
                conflict.winner,
                conflict.ignored.join(", ")
            );
        }
    }

    let mut results = MountResult {
        status: "ok".to_string(),
        partitions: BTreeMap::new(),
        plan,
    };
    let mut first_error = None;
    let mut has_problem = false;
    let mut has_success = false;

    for name in ordered_names {
        let entries = module_entries.get(name).map(Vec::as_slice).unwrap_or(&[]);
        let partition_result = mount_partition_isolated(name, entries);
        let active = partition_result.status != "skipped"
            || !partition_result.mounted_modules.is_empty()
            || !partition_result.failed_modules.is_empty()
            || !partition_result.degraded.is_empty()
            || partition_result.error.is_some();
        if active {
            info!(
                target: "overlayfsx::mount",
                "Mounted /{}: {} [{}]",
                name,
                partition_result.status,
                partition_result.mounted_modules.join(", ")
            );
            for failure in &partition_result.failed_modules {
                warn!(
                    target: "overlayfsx::mount",
                    "Failed /{} module {}: {}",
                    name,
                    failure.id,
                    failure.error
                );
            }
            for issue in &partition_result.degraded {
                warn!(
                    target: "overlayfsx::mount",
                    "Degraded /{} {}: {}",
                    name,
                    issue.path,
                    issue.error
                );
            }
            if let Some(err) = &partition_result.error {
                warn!(target: "overlayfsx::mount", "Mount /{} error: {}", name, err);
            }
        }
        if partition_result.status == "ok" || partition_result.status == "partial" {
            has_success = true;
        }
        if partition_result.status == "failed" || partition_result.status == "partial" {
            has_problem = true;
            if first_error.is_none() {
                first_error = Some(anyhow!("mount {name} {}", partition_result.status));
            }
        }
        results.partitions.insert(name.to_string(), partition_result);
    }

    match std::fs::read_to_string("/proc/self/mountinfo") {
        Ok(mountinfo) => {
            for (name, partition) in &mut results.partitions {
                if partition.status != "ok" && partition.status != "partial" {
                    continue;
                }
                let plan = results.plan.partitions.get(name).cloned().unwrap_or_default();
                let verification = verify_partition_mount(name, partition, &plan, &mountinfo);
                if !verification.mount_present || !verification.lowerdir_ok {
                    for err in &verification.errors {
                        warn!(target: "overlayfsx::mount", "Verify /{}: {err}", name);
                    }
                    if partition.error.is_none() {
                        partition.error = Some(verification.errors.join("; "));
                    }
                    if partition.status == "ok" {
                        partition.status = "partial".to_string();
                    }
                    has_problem = true;
                    if first_error.is_none() {
                        first_error = Some(anyhow!("verify {name} failed"));
                    }
                }
                partition.verification = verification;
            }
        }
        Err(e) => {
            warn!(target: "overlayfsx::mount", "Verify: mountinfo unavailable ({e})");
            for (name, partition) in &mut results.partitions {
                if partition.status == "ok" || partition.status == "partial" {
                    partition.verification.errors.push(format!("mountinfo unavailable: {e}"));
                    warn!(target: "overlayfsx::mount", "Verify /{}: mountinfo unavailable", name);
                    has_problem = true;
                    if first_error.is_none() {
                        first_error = Some(anyhow!("verify {name} mountinfo unavailable"));
                    }
                }
            }
        }
    }
    results.status = if !has_problem {
        "ok"
    } else if has_success {
        "partial"
    } else {
        "failed"
    }
    .to_string();
    write_mount_result(&results);
    info!(target: "overlayfsx::mount", "Mount result: {}", results.status);

    if let Some(e) = first_error {
        return Err(e);
    }

    Ok(())
}
