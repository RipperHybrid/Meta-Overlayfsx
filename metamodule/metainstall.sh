#!/system/bin/sh
############################################
# overlayfsx metainstall.sh
# Module installation hook
############################################

# Constants
OFX_IMG_FILE="/data/adb/metamodule/modules.img"
OFX_META_DIR="/data/adb/metamodule"
OFX_MNT_DIR="$OFX_META_DIR/mnt"

. "$OFX_META_DIR"/utils.sh || exit 1
unzip -o "$ZIPFILE" module.prop -d "$TMPDIR" >&2
MODNAME=$(ofx_get_prop name "$TMPDIR/module.prop")
MODID=$(ofx_get_prop id "$TMPDIR/module.prop")
MODVER=$(ofx_get_prop version "$TMPDIR/module.prop")
MODVERCODE=$(ofx_get_prop versionCode "$TMPDIR/module.prop")

if ! ofx_valid_module_id "$MODID"; then
    echo "- Invalid module ID in module.prop: $MODID" >&2
    exit 1
fi

ofx_log INFO "Installing $MODID"

# Install module using the root manager install_module function
install_module

if ofx_module_requires_overlay_move; then
    ofx_ensure_image_mounted

    # Run the conflict scan before moving files
    if ! ofx_check_conflicts; then
        ofx_log ERROR "Conflict scan failed for $MODID"
        exit 1
    fi

    # Move files to image
    if ! ofx_post_install_to_image; then
        ofx_log ERROR "Module content was not staged for $MODID"
        exit 1
    fi
    ofx_log INFO "Staged $MODID for next boot."
fi

if [ -n "$OFX_CONFLICT_SUMMARY" ]; then
    ofx_log WARN "⚠️ $MODID still conflicts on $OFX_CONFLICT_SUMMARY."
else
    ofx_log INFO "Installation finished for $MODID"
fi