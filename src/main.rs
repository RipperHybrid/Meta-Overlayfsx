// CLI entrypoint for overlayfsx
// Dispatches mount (default), inspect, policy, xcp, and help commands

use anyhow::{bail, Result};
use log::info;

mod defs;
mod mount;
mod xcp;
mod inspect;

fn print_help() {
    info!(target: "overlayfsx::help", "Meta OverlayFS Tool (overlayfsx)");
    info!(target: "overlayfsx::help", "Usage: overlayfsx [COMMAND] [OPTIONS]");
    info!(target: "overlayfsx::help", "");
    info!(target: "overlayfsx::help", "Commands:");
    info!(target: "overlayfsx::help", "  (none)      Mount all enabled modules (Default behavior during boot)");
    info!(target: "overlayfsx::help", "  inspect     View active mounts and file conflicts");
    info!(target: "overlayfsx::help", "              Options:");
    info!(target: "overlayfsx::help", "                -r, --raw    Output data in pure JSON format for WebUI parsing");
    info!(target: "overlayfsx::help", "                --desc       Output a single-line summary for module.prop");
    info!(target: "overlayfsx::help", "  policy      Show or update mount policy");
    info!(target: "overlayfsx::help", "              Usage:");
    info!(target: "overlayfsx::help", "                policy show [--raw]");
    info!(target: "overlayfsx::help", "                policy import < policy.json");
    info!(target: "overlayfsx::help", "                policy set-order auto|manual");
    info!(target: "overlayfsx::help", "                policy set-priority <module_id> <n>");
    info!(target: "overlayfsx::help", "                policy clear-priority <module_id>");
    info!(target: "overlayfsx::help", "                policy disable-module|enable-module <module_id>");
    info!(target: "overlayfsx::help", "  xcp         Copy sparse file with optional hole punching");
    info!(target: "overlayfsx::help", "              Options:");
    info!(target: "overlayfsx::help", "                --punch-hole Punch holes in the destination file");
    info!(target: "overlayfsx::help", "  -h, --help  Show this help message");
}

fn main() -> Result<()> {
    // 1. Initialize logger FIRST so help menus and early exits can log properly
    env_logger::builder()
        .filter_level(log::LevelFilter::Info)
        .init();

    let args: Vec<String> = std::env::args().collect();

    // 2. Check for help flag early
    match args.get(1).map(String::as_str) {
        Some("-h" | "--help") => {
            print_help();
            return Ok(());
        }
        Some("xcp") => return xcp::run(&args[2..]),
        Some("inspect") => return inspect::run(&args[2..]),
        Some("policy") => return mount::run_policy(&args[2..]),
        Some(cmd) => bail!("unknown command: {cmd}"),
        None => {}
    }

    // 3. Main Mount Sequence
    let metadata_dir = std::env::var("MODULE_METADATA_DIR")
        .unwrap_or_else(|_| defs::MODULE_METADATA_DIR.to_string());
    let content_dir = std::env::var("MODULE_CONTENT_DIR")
        .unwrap_or_else(|_| defs::MODULE_CONTENT_DIR.to_string());

    mount::mount_modules_systemlessly(&metadata_dir, &content_dir)?;

    info!(target: "overlayfsx::main", "Mount completed successfully");
    Ok(())
}