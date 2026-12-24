#!/system/bin/sh

. "$MODPATH/utils.sh"

if [ -z "$APATCH" ] && [ -z "$KSU" ]; then
    abort "! Unsupported root manager. KernelSU or APatch required"
fi

MOD_VER=$(ofx_get_prop version "$MODPATH/module.prop")
MOD_CODE=$(ofx_get_prop versionCode "$MODPATH/module.prop")
OFX_DEVICE=$(getprop ro.product.device 2>/dev/null)
OFX_MODEL=$(getprop ro.product.model 2>/dev/null)
OFX_ANDROID=$(getprop ro.build.version.release 2>/dev/null)
OFX_SDK=$(getprop ro.build.version.sdk 2>/dev/null)
ABI=$(grep_get_prop ro.product.cpu.abi)
OFX_TIMESTAMP=$(date '+%Y-%m-%d %H:%M:%S %Z' 2>/dev/null || date '+%H:%M:%S' 2>/dev/null || printf -- '-')

ui_print "  ================================"
ui_print "           Info OverlayFSX"
ui_print "  ================================"
ui_print "- Version: $MOD_VER ($MOD_CODE)"
ui_print "- Device: ${OFX_DEVICE:-unknown} (${OFX_MODEL:-unknown})"
ui_print "- Android: ${OFX_ANDROID:-unknown} (SDK ${OFX_SDK:-unknown})"
ui_print "- ABI: ${ABI:-unknown}"
ui_print "- Time: $OFX_TIMESTAMP"
ui_print "  ================================"

# 1. Architecture Detection & Binary Extraction
# Select proper binary to avoid executing incompatible formats
case "$ABI" in
    arm64-v8a)
        ARCH_BINARY="overlayfsx-aarch64"
        REMOVE_BINARY="overlayfsx-x86_64"
        ui_print "- Selected architecture: ARM64"
        ;;
    x86_64)
        ARCH_BINARY="overlayfsx-x86_64"
        REMOVE_BINARY="overlayfsx-aarch64"
        ui_print "- Selected architecture: x86_64"
        ;;
    *)
        abort "- Unsupported architecture: $ABI"
        ;;
esac

[ ! -f "$MODPATH/$ARCH_BINARY" ] && abort "- Binary not found: $ARCH_BINARY"

ui_print "- Installing $ARCH_BINARY as overlayfsx"

# Clean up and assign execution permissions
mv "$MODPATH/$ARCH_BINARY" "$MODPATH/overlayfsx" || abort "- Failed to rename binary"
rm -f "$MODPATH/$REMOVE_BINARY"
chmod 755 "$MODPATH/overlayfsx" || abort "- Failed to set permissions"

ui_print "- Binary installed: $MODPATH/overlayfsx (removed $REMOVE_BINARY)"

OLD_MODULE_PROP="/data/adb/modules/$MODID/module.prop"
OLD_LOG=""
if [ -f "$OLD_MODULE_PROP" ]; then
    OLD_LOG=$(ofx_get_prop log "$OLD_MODULE_PROP")
fi

if [ -n "$OLD_LOG" ] && [ "$OLD_LOG" != "none" ] && [ "$OLD_LOG" != "unknown" ] && ofx_log_is_valid "$OLD_LOG"; then
    ofx_modify_prop log "$OLD_LOG" "$MODPATH/module.prop"
    ui_print "- Preserved current log pointer"
else
    ofx_modify_prop log none "$MODPATH/module.prop"
    rm -f "$OFX_LOG_BOOT_MARKER"
    ui_print "- Reset log pointer for this update"
fi

# 2. Ext4 Image Setup (Creation or Reuse)
IMG_FILE="$MODPATH/modules.img"
IMG_SIZE_MB=2048
EXISTING_IMG="/data/adb/modules/$MODID/modules.img"
IS_FIRST_INSTALL=false

if [ -f "$EXISTING_IMG" ]; then
    ui_print "- Reusing modules image: $EXISTING_IMG"
    # Preserve synced modules during updates
    "$MODPATH/overlayfsx" xcp "$EXISTING_IMG" "$IMG_FILE" || abort "- Failed to copy existing modules image"
    ui_print "- Image copied to $IMG_FILE"
    # xcp fsyncs the copy before loop reads the ext4 superblock
    chcon "u:object_r:$(ofx_image_context):s0" "$IMG_FILE" 2>/dev/null || true
    export OFX_MNT_DIR="$MODPATH/mnt_check"
    if ofx_verify_image_ro "$IMG_FILE" "$OFX_MNT_DIR"; then
        if [ "${OFX_VERIFY_RETRIES:-0}" -gt 0 ]; then
            ui_print "- Verified copied image (read-only mount, attempt $((OFX_VERIFY_RETRIES + 1)) of ${OFX_VERIFY_ATTEMPTS:-3})"
        else
            ui_print "- Verified copied image (read-only mount)"
        fi
    else
        rm -f "$IMG_FILE"
        abort "- Copied image failed read-only verification after ${OFX_VERIFY_ATTEMPTS:-3} attempts${OFX_VERIFY_ERROR:+: $OFX_VERIFY_ERROR}"
    fi
else
    ui_print "- Creating ${IMG_SIZE_MB}MB sparse ext4 image"
    IS_FIRST_INSTALL=true

    # Create sparse file (Logical 2GB, takes 0 bytes on disk initially)
    truncate -s ${IMG_SIZE_MB}M "$IMG_FILE" || abort "- Failed to create image file"
    /system/bin/mke2fs -t ext4 -O ^has_journal -F "$IMG_FILE" >/dev/null 2>&1 || abort "- Failed to format ext4 image"

    ui_print "- Image created: $IMG_FILE"
fi

# 3. First-Time Module Sync (Existing/Pending Modules)
if [ "$IS_FIRST_INSTALL" = true ]; then
    ui_print "  ================================"
    ui_print "- Warning: module sync is experimental"
    ui_print "- Behavior varies by device"
    ui_print "- Unexpected boot issues are possible"
    ui_print "  ================================"
    ui_print " "
    ui_print "- Sync existing and pending modules now?"
    ui_print "- Vol Up = Yes, Vol Down or no key = No"

    if ofx_chooseport 10; then
        ui_print " "
        ui_print "- Initializing module sync"

        mkdir -p /data/adb/metamodule
        export OFX_MNT_DIR="$MODPATH/mnt_temp"
        export OFX_IMG_FILE="$MODPATH/modules.img"

        # Force write and fix SELinux context before loop mount
        ofx_sync
        if ! chcon "u:object_r:$(ofx_image_context):s0" "$OFX_IMG_FILE"; then
            ui_print "- Warning: image context was not applied"
        fi

        if ofx_mount_image_rw "$OFX_IMG_FILE" "$OFX_MNT_DIR"; then
            if [ "${OFX_MOUNT_RETRIES:-0}" -gt 0 ]; then
                ui_print "- Mounted image for initial sync (attempt $((OFX_MOUNT_RETRIES + 1)) of ${OFX_MOUNT_ATTEMPTS:-3})"
            fi
            ORIG_MODPATH="$MODPATH"
            ORIG_MODID="$MODID"
            SYNC_COUNT=0
            SYNC_FAILED=false
            SYNC_STAGED_IDS=""
            SYNC_SEEN_IDS=""

            # Pending updates are staged first, then active copies with new IDs
            for base_dir in /data/adb/modules_update /data/adb/modules; do
                [ ! -d "$base_dir" ] && continue
                ui_print "- Scanning $base_dir"

                for target_mod in "$base_dir"/*/; do
                    [ ! -d "$target_mod" ] && continue

                    target_id=$(basename "$target_mod")
                    if ! ofx_valid_module_id "$target_id"; then
                        ui_print "- Skipping invalid module ID: $target_id"
                        continue
                    fi

                    # Prevent overlayfsx from trying to sync itself
                    [ "$target_id" = "$ORIG_MODID" ] && continue
                    [ "$target_id" = "overlayfsx" ] && continue
                    [ "$target_id" = "meta-overlayfsx" ] && continue

                    # Skip IDs that were already staged from modules_update
                    case " $SYNC_SEEN_IDS " in
                        *" $target_id "*) continue ;;
                    esac

                    # Hijack global variables so utils.sh affects the target
                    export MODPATH="$target_mod"
                    export MODID="$target_id"

                    if ofx_module_requires_overlay_move quiet; then
                        dir_label="active"
                        [ "$base_dir" = "/data/adb/modules_update" ] && dir_label="pending"

                        ui_print "- Syncing $dir_label module: $MODID"
                        if ! ofx_check_conflicts; then
                            SYNC_FAILED=true
                            continue
                        fi

                        SYNC_STAGED_IDS="$SYNC_STAGED_IDS $MODID"
                        if ofx_post_install_to_image; then
                            SYNC_SEEN_IDS="$SYNC_SEEN_IDS $target_id"
                            SYNC_COUNT=$((SYNC_COUNT + 1))
                            ui_print "- Synced $MODID"
                        else
                            SYNC_FAILED=true
                            ui_print "- Failed to sync $MODID"
                        fi
                    fi
                done
            done

            export MODPATH="$ORIG_MODPATH"
            export MODID="$ORIG_MODID"

            if [ "$SYNC_FAILED" = true ]; then
                for staged_id in $SYNC_STAGED_IDS; do
                    rm -rf "$OFX_MNT_DIR/${staged_id}_update" "$OFX_MNT_DIR/${staged_id}_update.tmp" "$OFX_MNT_DIR/${staged_id}_update.old"
                done
            fi

            ofx_sync
            umount "$OFX_MNT_DIR" || umount -l "$OFX_MNT_DIR"
            losetup -d "$OFX_LOOPDEV" 2>/dev/null || true
            rmdir "$OFX_MNT_DIR" 2>/dev/null

            if [ "$SYNC_FAILED" = true ]; then
                abort "- Module sync failed"
            fi

            if [ "$SYNC_COUNT" -gt 0 ]; then
                ui_print "- Successfully synced $SYNC_COUNT modules"
            else
                ui_print "- No existing or pending modules required syncing"
            fi
        else
            abort "- Could not mount image for initial sync after ${OFX_MOUNT_ATTEMPTS:-3} attempts${OFX_MOUNT_ERROR:+: $OFX_MOUNT_ERROR}"
        fi
    else
        ui_print " "
        ui_print "- Skipping module sync"
    fi
fi

ui_print "- Installation complete. Reboot to apply changes"