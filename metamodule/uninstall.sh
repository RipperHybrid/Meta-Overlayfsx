#!/system/bin/sh
############################################
# overlayfsx uninstall.sh
# Cleanup script for metamodule removal
############################################

MODDIR="${0%/*}"
. "$MODDIR/utils.sh"

OFX_META_DIR="/data/adb/metamodule"
MNT_DIR="$OFX_META_DIR/mnt"
IMG_FILE="$OFX_META_DIR/modules.img"
if [ ! -f "$IMG_FILE" ]; then
    for candidate in "$MODDIR/modules.img" "/data/adb/modules/meta-overlayfsx/modules.img"; do
        if [ -f "$candidate" ]; then
            IMG_FILE="$candidate"
            break
        fi
    done
fi
if [ ! -d "$OFX_META_DIR" ]; then
    MNT_DIR="$MODDIR/mnt"
fi
MOUNTED_BY_UNINSTALL=false

# /dev is tmpfs, so this trace is wiped on reboot
# This is a regular log file, not a device node
OFX_UNINSTALL_TRACE="/dev/overlayfsx-uninstall.log"
ofx_uninstall_trace() {
    printf -- '- %s\n' "$1" >> "$OFX_UNINSTALL_TRACE" 2>/dev/null || true
}

ofx_uninstall_trace "Uninstall trace started"
ofx_uninstall_trace "Image file: $IMG_FILE"
ofx_uninstall_trace "Mount dir: $MNT_DIR"

if mountpoint -q "$MNT_DIR" 2>/dev/null; then
    ofx_uninstall_trace "Using image: already mounted"
elif [ -f "$IMG_FILE" ]; then
    ofx_uninstall_trace "Using image: $IMG_FILE"
    chcon "u:object_r:$(ofx_image_context):s0" "$IMG_FILE" 2>/dev/null || true
    if ofx_mount_image_rw "$IMG_FILE" "$MNT_DIR"; then
        MOUNTED_BY_UNINSTALL=true
        ofx_uninstall_trace "Image mounted by uninstall"
    else
        ofx_uninstall_trace "Image mount failed${OFX_MOUNT_ERROR:+: $OFX_MOUNT_ERROR}"
    fi
else
    ofx_uninstall_trace "Image file missing, fallback to installed module scan"
fi

if mountpoint -q "$MNT_DIR" 2>/dev/null; then
    ofx_uninstall_trace "Source: image"
    ofx_uninstall_trace "Scanning image modules"
    IMAGE_ENTRY_COUNT=0
    DISABLE_COUNT=0
    # Find all modules in the meta image
    for module_dir in "$MNT_DIR"/*; do
        if [ -d "$module_dir" ] && [ "$(basename "$module_dir")" != "lost+found" ]; then
            MODULE_NAME=$(basename "$module_dir")
            IMAGE_ENTRY_COUNT=$((IMAGE_ENTRY_COUNT + 1))
            MODULE_REAL_ID="$MODULE_NAME"
            # Staged image dirs keep an _update suffix until the next boot swap
            case "$MODULE_REAL_ID" in
                *_update.tmp) STRIPPED_ID="${MODULE_REAL_ID%_update.tmp}" ;;
                *_update.old) STRIPPED_ID="${MODULE_REAL_ID%_update.old}" ;;
                *_swap.old) STRIPPED_ID="${MODULE_REAL_ID%_swap.old}" ;;
                *_update) STRIPPED_ID="${MODULE_REAL_ID%_update}" ;;
                *) STRIPPED_ID="" ;;
            esac
            if [ -n "$STRIPPED_ID" ] && ofx_valid_module_id "$STRIPPED_ID" && [ ! -d "/data/adb/modules/$MODULE_REAL_ID" ]; then
                MODULE_REAL_ID="$STRIPPED_ID"
            fi
            if ! ofx_valid_module_id "$MODULE_REAL_ID"; then
                ofx_uninstall_trace "Invalid image entry: $MODULE_NAME"
                continue
            fi
            MODULE_DISABLE_FLAG="/data/adb/modules/$MODULE_REAL_ID/disable"
            MODULE_REAL_DIR="/data/adb/modules/$MODULE_REAL_ID"

            # Only disable if the module actually exists in /data/adb/modules/
            if [ -d "$MODULE_REAL_DIR" ]; then
                if touch "$MODULE_DISABLE_FLAG" 2>/dev/null; then
                    DISABLE_COUNT=$((DISABLE_COUNT + 1))
                    ofx_uninstall_trace "Disabled module: $MODULE_REAL_ID (image: $MODULE_NAME)"
                else
                    ofx_uninstall_trace "Disable failed: $MODULE_REAL_ID"
                fi
            else
                ofx_uninstall_trace "No installed module dir: $MODULE_REAL_ID (image: $MODULE_NAME)"
            fi
        fi
    done
    ofx_uninstall_trace "Image entries: $IMAGE_ENTRY_COUNT, disabled: $DISABLE_COUNT"

    if [ "$MOUNTED_BY_UNINSTALL" = true ]; then
        umount "$MNT_DIR" 2>/dev/null || umount -l "$MNT_DIR" 2>/dev/null
        [ -n "$OFX_LOOPDEV" ] && losetup -d "$OFX_LOOPDEV" 2>/dev/null || true
        ofx_uninstall_trace "Unmounted image"
    fi
else
    ofx_uninstall_trace "Source: installed module scan (/data/adb/modules)"
    SCAN_COUNT=0
    DISABLE_COUNT=0
    for module_dir in /data/adb/modules/*; do
        [ -d "$module_dir" ] || continue
        MODULE_REAL_ID=$(basename "$module_dir")
        [ "$MODULE_REAL_ID" = "meta-overlayfsx" ] && continue
        if ! ofx_valid_module_id "$MODULE_REAL_ID"; then
            continue
        fi
        MODULE_REAL_DIR="/data/adb/modules/$MODULE_REAL_ID"
        [ -f "$MODULE_REAL_DIR/module.prop" ] || continue
        [ -f "$MODULE_REAL_DIR/skip_mount" ] && continue
        HAS_OVERLAY=false
        for part in system vendor product system_ext odm oem; do
            if [ -d "$MODULE_REAL_DIR/$part" ]; then
                HAS_OVERLAY=true
                break
            fi
        done
        [ "$HAS_OVERLAY" = true ] || continue
        SCAN_COUNT=$((SCAN_COUNT + 1))
        MODULE_DISABLE_FLAG="$MODULE_REAL_DIR/disable"
        if touch "$MODULE_DISABLE_FLAG" 2>/dev/null; then
            DISABLE_COUNT=$((DISABLE_COUNT + 1))
            ofx_uninstall_trace "Disabled module: $MODULE_REAL_ID (scan)"
        else
            ofx_uninstall_trace "Disable failed: $MODULE_REAL_ID"
        fi
    done
    ofx_uninstall_trace "Scanned modules: $SCAN_COUNT, disabled: $DISABLE_COUNT"
fi

# Clean up mount directory
rmdir "$MNT_DIR" 2>/dev/null

ofx_uninstall_trace "Removing state directory"
rm -rf /data/adb/overlayfsx
ofx_uninstall_trace "Uninstall trace complete"

exit 0