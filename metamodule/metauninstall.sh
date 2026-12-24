#!/system/bin/sh
############################################
# overlayfsx metauninstall.sh
# Module uninstallation hook for ext4 image cleanup
############################################

MODDIR="${0%/*}"
. "$MODDIR/utils.sh" || exit 1

# Constants
OFX_MNT_DIR="/data/adb/metamodule/mnt"

if ! ofx_valid_module_id "$MODULE_ID"; then
    ofx_log ERROR "Refusing image cleanup for invalid module ID: $MODULE_ID"
    exit 1
fi

ofx_log INFO "Meta uninstall cleanup requested for $MODULE_ID"

# Check if image is mounted
if ! mountpoint -q "$OFX_MNT_DIR" 2>/dev/null; then
    ofx_log INFO "Image is not mounted, nothing to clean for $MODULE_ID"
    exit 0
fi

# Remove module content from image
OFX_CLEANUP_FOUND=false
for OFX_SUFFIX in "" "_update" "_update.tmp" "_update.old" "_swap.old"; do
    MOD_IMG_DIR="$OFX_MNT_DIR/${MODULE_ID}${OFX_SUFFIX}"
    if [ -d "$MOD_IMG_DIR" ] || [ -L "$MOD_IMG_DIR" ]; then
        OFX_CLEANUP_FOUND=true
        ofx_log INFO "Removing image payload for ${MODULE_ID}${OFX_SUFFIX}"
        if rm -rf "$MOD_IMG_DIR"; then
            ofx_log INFO "Removed image payload for ${MODULE_ID}${OFX_SUFFIX}"
        else
            ofx_log WARN "Failed to remove image payload for ${MODULE_ID}${OFX_SUFFIX}"
        fi
    fi
done
rm -f "$OFX_LOG_ROOT/swap-${MODULE_ID}.journal" 2>/dev/null || true
if [ "$OFX_CLEANUP_FOUND" = false ]; then
    ofx_log INFO "No image payload found for $MODULE_ID"
fi

exit 0