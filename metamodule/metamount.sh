#!/system/bin/sh
############################################
# overlayfsx metamount.sh
# Module mount handler for dual-directory mounting
############################################

# Use the root manager metamodule path to prevent VFS double-mount collisions
OFX_META_DIR="/data/adb/metamodule"

. "$OFX_META_DIR"/utils.sh || exit 1
ofx_ensure_current_log
OFX_MOUNT_RESULT_FILE="$OFX_LOG_ROOT/mount-result.json"
rm -f "$OFX_MOUNT_RESULT_FILE"
OFX_IMG_FILE="$OFX_META_DIR/modules.img"
OFX_MNT_DIR="$OFX_META_DIR/mnt"
OFX_RW_ROOT="/data/adb/modules/.rw"
OFX_PARTITIONS="system vendor product system_ext odm oem"
export MODULE_METADATA_DIR="/data/adb/modules"
# Keep internal UI log paths unified
OFX_LOG_FILE=$(ofx_log_path)
[ -n "$OFX_LOG_FILE" ] || OFX_LOG_FILE="$OFX_LOG_DIR/overlayfsx-fallback.log"

# Marker consumed by the first post-mount run to avoid APatch double execution
OFX_OFMOUNT="$OFX_META_DIR/ofmount"
: > "$OFX_OFMOUNT"

OFX_CONTEXT_TYPE=$(ofx_image_context)
OFX_IMAGE_CONTEXT="u:object_r:$OFX_CONTEXT_TYPE:s0"

# Early exit keeps the failure description until mount and inspection succeed
OFX_DESC_PARTS="📦 Modules Active: 0 | Mount: Failed"
trap '
    OFX_EXIT_CODE=$?
    OFX_DESC="$OFX_DESC_PARTS"
    [ "$OFX_EXIT_CODE" -ne 0 ] && OFX_DESC="$OFX_DESC | Reboot to retry"
    ofx_modify_prop "description" "$OFX_DESC | Next-Gen OverlayFS engine with real-time kernel inspection & native WebUI." "$OFX_MODULE_PROP"
' EXIT

# Compact the image on boot while it is still unmounted
OFX_OPTIMIZE_FLAG="$OFX_LOG_ROOT/optimize"
OFX_COMPACT_JOURNAL="$OFX_LOG_ROOT/compact-image.journal"
OFX_NEW_IMG="$OFX_IMG_FILE.new"
OFX_BACKUP_IMG="$OFX_IMG_FILE.bak"

# Recover interrupted compaction before mount/optimize
if [ -f "$OFX_COMPACT_JOURNAL" ]; then
    C_STEP=$(grep -m1 '^step=' "$OFX_COMPACT_JOURNAL" | cut -d= -f2-)
    ofx_log WARN "Recovering interrupted image compaction (step=${C_STEP:-unknown})"
    if [ "$C_STEP" = "swapped" ] && [ -f "$OFX_IMG_FILE" ]; then
        if ofx_verify_image_ro "$OFX_IMG_FILE" "$OFX_MNT_DIR.verify" 2>/dev/null; then
            rm -f "$OFX_NEW_IMG" "$OFX_BACKUP_IMG" "$OFX_COMPACT_JOURNAL"
            ofx_log INFO "Compaction already completed, cleaned staging image"
        elif [ -f "$OFX_BACKUP_IMG" ] && mv "$OFX_BACKUP_IMG" "$OFX_IMG_FILE"; then
            rm -f "$OFX_NEW_IMG" "$OFX_BACKUP_IMG" "$OFX_COMPACT_JOURNAL"
            ofx_log INFO "Restored original image after failed verification"
        else
            ofx_log ERROR "Swapped image failed verification, keeping recovery state"
        fi
    elif [ -f "$OFX_BACKUP_IMG" ] && [ ! -f "$OFX_IMG_FILE" ]; then
        if mv "$OFX_BACKUP_IMG" "$OFX_IMG_FILE"; then
            rm -f "$OFX_NEW_IMG" "$OFX_BACKUP_IMG" "$OFX_COMPACT_JOURNAL"
            ofx_log INFO "Restored original image after failed compaction swap"
        else
            ofx_log ERROR "Failed to restore original image from backup, keeping recovery state"
        fi
    else
        rm -f "$OFX_NEW_IMG" "$OFX_BACKUP_IMG" "$OFX_COMPACT_JOURNAL"
        ofx_log INFO "Cleared incomplete compaction state"
    fi
fi

if [ -f "$OFX_OPTIMIZE_FLAG" ]; then
    if mountpoint -q "$OFX_MNT_DIR" 2>/dev/null; then
        ofx_log WARN "Image already mounted, deferring compaction to next boot"
    elif [ ! -x "$OFX_META_DIR/overlayfsx" ]; then
        ofx_log ERROR "Binary missing, cannot compact image"
        rm -f "$OFX_OPTIMIZE_FLAG"
    else
        C_BEFORE_KB=$(du -sk "$OFX_IMG_FILE" 2>/dev/null | awk '{print $1}')
        ofx_log INFO "Compacting modules image before mount (on-disk: ${C_BEFORE_KB:-unknown}K)"
        rm -f "$OFX_NEW_IMG" "$OFX_BACKUP_IMG"
        printf 'step=started\n' > "$OFX_COMPACT_JOURNAL"
        if "$OFX_META_DIR/overlayfsx" xcp "$OFX_IMG_FILE" "$OFX_NEW_IMG" --punch-hole; then
            printf 'step=copied\n' > "$OFX_COMPACT_JOURNAL"
            ofx_sync
            chmod 644 "$OFX_NEW_IMG"
            chcon "$OFX_IMAGE_CONTEXT" "$OFX_NEW_IMG" 2>/dev/null || true
            if ofx_verify_image_ro "$OFX_NEW_IMG" "$OFX_MNT_DIR.verify"; then
                [ "${OFX_VERIFY_RETRIES:-0}" -gt 0 ] && ofx_log INFO "Image verification passed on attempt $((OFX_VERIFY_RETRIES + 1)) of ${OFX_VERIFY_ATTEMPTS:-3}"
                printf 'step=verified\n' > "$OFX_COMPACT_JOURNAL"
                rm -f "$OFX_BACKUP_IMG"
                if cp -af "$OFX_IMG_FILE" "$OFX_BACKUP_IMG"; then
                    printf 'step=backup\n' > "$OFX_COMPACT_JOURNAL"
                    if mv "$OFX_NEW_IMG" "$OFX_IMG_FILE"; then
                        printf 'step=swapped\n' > "$OFX_COMPACT_JOURNAL"
                        if ofx_verify_image_ro "$OFX_IMG_FILE" "$OFX_MNT_DIR.verify"; then
                            [ "${OFX_VERIFY_RETRIES:-0}" -gt 0 ] && ofx_log INFO "Post-swap image verification passed on attempt $((OFX_VERIFY_RETRIES + 1)) of ${OFX_VERIFY_ATTEMPTS:-3}"
                            rm -f "$OFX_BACKUP_IMG" "$OFX_COMPACT_JOURNAL"
                            C_AFTER_KB=$(du -sk "$OFX_IMG_FILE" 2>/dev/null | awk '{print $1}')
                            ofx_log INFO "Image compaction complete (on-disk: ${C_BEFORE_KB:-unknown}K -> ${C_AFTER_KB:-unknown}K)"
                        else
                            ofx_log ERROR "Compacted image failed post-swap verification: $OFX_VERIFY_ERROR"
                            if mv "$OFX_BACKUP_IMG" "$OFX_IMG_FILE"; then
                                ofx_log INFO "Restored original image after failed verification"
                                rm -f "$OFX_COMPACT_JOURNAL"
                            else
                                ofx_log ERROR "Failed to restore original image after failed verification"
                            fi
                        fi
                    else
                        ofx_log ERROR "Failed to replace image after compaction"
                        rm -f "$OFX_NEW_IMG" "$OFX_BACKUP_IMG" "$OFX_COMPACT_JOURNAL"
                    fi
                else
                    ofx_log ERROR "Failed to backup original image before compaction swap"
                    rm -f "$OFX_NEW_IMG" "$OFX_BACKUP_IMG" "$OFX_COMPACT_JOURNAL"
                fi
            else
                ofx_log ERROR "Compacted image failed read-only verification, keeping current image: $OFX_VERIFY_ERROR"
                rm -f "$OFX_NEW_IMG" "$OFX_BACKUP_IMG" "$OFX_COMPACT_JOURNAL"
            fi
        else
            ofx_log ERROR "Image compaction failed, keeping current image"
            rm -f "$OFX_NEW_IMG" "$OFX_BACKUP_IMG" "$OFX_COMPACT_JOURNAL"
        fi
        rm -f "$OFX_OPTIMIZE_FLAG"
    fi
fi

# Ensure ext4 image is mounted
if ! mountpoint -q "$OFX_MNT_DIR" 2>/dev/null; then
    if [ ! -f "$OFX_IMG_FILE" ]; then
        ofx_log ERROR "Image file not found at $OFX_IMG_FILE"
        exit 1
    fi

    OFX_CONTEXT_READY=false
    OFX_CONTEXT_ATTEMPTS=0
    OFX_LIVE_CONTEXT="unknown"
    while [ "$OFX_CONTEXT_ATTEMPTS" -lt 10 ]; do
        OFX_CHCON_OUTPUT=$(chcon "$OFX_IMAGE_CONTEXT" "$OFX_IMG_FILE" 2>&1)
        if [ -z "$OFX_CHCON_OUTPUT" ]; then
            OFX_LIVE_CONTEXT=$(ls -Z "$OFX_IMG_FILE" 2>/dev/null)
            case "$OFX_LIVE_CONTEXT" in
                *":$OFX_CONTEXT_TYPE:s0"*)
                    OFX_CONTEXT_READY=true
                    break
                    ;;
            esac
        else
            OFX_LIVE_CONTEXT="$OFX_CHCON_OUTPUT"
        fi
        OFX_CONTEXT_ATTEMPTS=$((OFX_CONTEXT_ATTEMPTS + 1))
        sleep 1
    done

    if [ "$OFX_CONTEXT_READY" != true ]; then
        ofx_log ERROR "Failed to apply $OFX_CONTEXT_TYPE context after $OFX_CONTEXT_ATTEMPTS attempts, current context: $OFX_LIVE_CONTEXT"
    fi

    if ! ofx_mount_image_rw "$OFX_IMG_FILE" "$OFX_MNT_DIR"; then
        ofx_log ERROR "Failed to mount image${OFX_MOUNT_ERROR:+: $OFX_MOUNT_ERROR}"
        exit 1
    fi
    [ "${OFX_MOUNT_RETRIES:-0}" -gt 0 ] && ofx_log INFO "Image mount passed on attempt $((OFX_MOUNT_RETRIES + 1)) of ${OFX_MOUNT_ATTEMPTS:-3}"
fi

# Binary path
BINARY="$OFX_META_DIR/overlayfsx"

if [ ! -f "$BINARY" ]; then
    ofx_log ERROR "Binary not found: $BINARY"
    exit 1
fi

# Apply staged updates from the ext4 image before generating the mount tree
ofx_log INFO "Applying pending module updates in image..."

# Stale staging cleanup follows rayrzy's Meta-Overlayfsx pull request #1
# A .tmp dir is never published, so it is always safe to remove
STALE_TMP_COUNT=0
for stale_tmp in "$OFX_MNT_DIR"/*_update.tmp; do
    [ -d "$stale_tmp" ] || continue
    ofx_log INFO "Removing incomplete staging data: $(basename "$stale_tmp")"
    rm -rf "$stale_tmp"
    STALE_TMP_COUNT=$((STALE_TMP_COUNT + 1))
done

# An interrupted publish can leave .old behind; restore it into an empty _update slot
STALE_OLD_COUNT=0
for old_dir in "$OFX_MNT_DIR"/*_update.old; do
    [ -d "$old_dir" ] || continue
    STALE_OLD_COUNT=$((STALE_OLD_COUNT + 1))
    live_dir="${old_dir%.old}"
    old_module=$(basename "${live_dir%_update}")
    if ! ofx_valid_module_id "$old_module"; then
        ofx_log INFO "Removing backup update with invalid name: $old_module"
        rm -rf "$old_dir" || ofx_log WARN "Failed to remove backup update: $old_module"
        continue
    fi
    if [ ! -d "$MODULE_METADATA_DIR/$old_module" ] && [ ! -d "/data/adb/modules_update/$old_module" ]; then
        ofx_log INFO "Removing backup update for uninstalled module: $old_module"
        rm -rf "$old_dir" || ofx_log WARN "Failed to remove backup update: $old_module"
    elif [ ! -e "$live_dir" ]; then
        ofx_log WARN "Restoring backup update: $(basename "$old_dir")"
        mv "$old_dir" "$live_dir" || ofx_log ERROR "Failed to restore backup: $(basename "$old_dir")"
    else
        ofx_log INFO "Removing superseded backup update: $(basename "$old_dir")"
        rm -rf "$old_dir"
    fi
done

if [ $STALE_TMP_COUNT -gt 0 ] || [ $STALE_OLD_COUNT -gt 0 ]; then
    ofx_log INFO "Staging cleanup handled $STALE_TMP_COUNT incomplete and $STALE_OLD_COUNT backup update(s)"
fi

# Recover interrupted swap journals before applying new updates
for journal in "$OFX_LOG_ROOT"/swap-*.journal; do
    [ -f "$journal" ] || continue
    J_MODULE=$(grep -m1 '^module=' "$journal" | cut -d= -f2-)
    J_WAS_DISABLED=$(grep -m1 '^was_disabled=' "$journal" | cut -d= -f2-)
    J_STEP=$(grep -m1 '^step=' "$journal" | cut -d= -f2-)
    if ! ofx_valid_module_id "$J_MODULE"; then
        ofx_log WARN "Removing invalid swap journal: $(basename "$journal")"
        rm -f "$journal"
        continue
    fi
    J_ORIG="$OFX_MNT_DIR/$J_MODULE"
    J_UPDATE="$OFX_MNT_DIR/${J_MODULE}_update"
    J_BACKUP="$OFX_MNT_DIR/${J_MODULE}_swap.old"
    J_DISABLE="$MODULE_METADATA_DIR/$J_MODULE/disable"
    ofx_log WARN "Recovering interrupted staged update swap for $J_MODULE (step=${J_STEP:-unknown})"
    if [ ! -e "$J_ORIG" ] && [ -e "$J_BACKUP" ]; then
        if mv "$J_BACKUP" "$J_ORIG"; then
            ofx_log INFO "Restored previous payload for $J_MODULE"
        else
            ofx_log ERROR "Failed to restore previous payload for $J_MODULE"
        fi
    fi
    if [ -e "$J_BACKUP" ] && [ -e "$J_ORIG" ]; then
        rm -rf "$J_BACKUP"
    fi
    if [ "$J_WAS_DISABLED" = "false" ] && [ -f "$J_DISABLE" ]; then
        rm -f "$J_DISABLE" 2>/dev/null || ofx_log WARN "Failed to re-enable $J_MODULE after swap recovery"
    fi
    rm -f "$journal"
done

UPDATE_FAILED=false
UPDATE_APPLIED_COUNT=0
UPDATE_SEEN_COUNT=0
UPDATE_REMOVED_COUNT=0
for update_dir in "$OFX_MNT_DIR"/*_update; do
    if [ -d "$update_dir" ]; then
        UPDATE_SEEN_COUNT=$((UPDATE_SEEN_COUNT + 1))
        original_dir="${update_dir%_update}"
        MODULE_NAME=$(basename "$original_dir")
        ofx_log INFO "Found staged update for $MODULE_NAME"
        if ! ofx_valid_module_id "$MODULE_NAME"; then
            ofx_log WARN "Removing staged update with invalid name: $MODULE_NAME"
            if rm -rf "$update_dir"; then
                UPDATE_REMOVED_COUNT=$((UPDATE_REMOVED_COUNT + 1))
            else
                ofx_log ERROR "Failed to remove staged update with invalid name: $MODULE_NAME"
                UPDATE_FAILED=true
            fi
            continue
        fi

        MODULE_META_DIR="$MODULE_METADATA_DIR/$MODULE_NAME"
        MODULE_DISABLE_FLAG="$MODULE_META_DIR/disable"
        if [ ! -d "$MODULE_META_DIR" ]; then
            PENDING_META_DIR="/data/adb/modules_update/$MODULE_NAME"
            if [ -d "$PENDING_META_DIR" ]; then
                MODULE_META_DIR="$PENDING_META_DIR"
                MODULE_DISABLE_FLAG="$MODULE_META_DIR/disable"
                ofx_log INFO "Using pending metadata for staged update: $MODULE_NAME"
            else
                if rm -rf "$update_dir"; then
                    ofx_log INFO "Removed staged update after uninstall: $MODULE_NAME"
                    UPDATE_REMOVED_COUNT=$((UPDATE_REMOVED_COUNT + 1))
                else
                    ofx_log ERROR "Failed to remove staged update after uninstall: $MODULE_NAME"
                    UPDATE_FAILED=true
                fi
                continue
            fi
        fi

        MODULE_WAS_DISABLED=false
        [ -f "$MODULE_DISABLE_FLAG" ] && MODULE_WAS_DISABLED=true
        SWAP_JOURNAL="$OFX_LOG_ROOT/swap-${MODULE_NAME}.journal"
        SWAP_BACKUP_DIR="$OFX_MNT_DIR/${MODULE_NAME}_swap.old"
        rm -rf "$SWAP_BACKUP_DIR" 2>/dev/null || true
        {
            printf 'module=%s\n' "$MODULE_NAME"
            printf 'was_disabled=%s\n' "$MODULE_WAS_DISABLED"
            printf 'step=prepared\n'
        } > "$SWAP_JOURNAL" || {
            ofx_log ERROR "Failed to write swap journal for $MODULE_NAME"
            UPDATE_FAILED=true
            continue
        }

        if ! touch "$MODULE_DISABLE_FLAG" 2>/dev/null; then
            ofx_log ERROR "Failed to disable $MODULE_NAME before update"
            rm -f "$SWAP_JOURNAL"
            UPDATE_FAILED=true
            continue
        fi
        printf 'step=disabled\n' >> "$SWAP_JOURNAL"

        ofx_log INFO "Applying staged update for $MODULE_NAME"
        if [ -e "$original_dir" ]; then
            if ! mv "$original_dir" "$SWAP_BACKUP_DIR"; then
                ofx_log ERROR "Failed to backup old payload for $MODULE_NAME"
                [ "$MODULE_WAS_DISABLED" = false ] && rm -f "$MODULE_DISABLE_FLAG" 2>/dev/null
                rm -f "$SWAP_JOURNAL"
                UPDATE_FAILED=true
                continue
            fi
            printf 'step=backup\n' >> "$SWAP_JOURNAL"
        fi

        if mv "$update_dir" "$original_dir"; then
            printf 'step=swapped\n' >> "$SWAP_JOURNAL"
            rm -rf "$SWAP_BACKUP_DIR" 2>/dev/null || ofx_log WARN "Failed to remove swap backup for $MODULE_NAME"
            if [ "$MODULE_WAS_DISABLED" = false ]; then
                rm -f "$MODULE_DISABLE_FLAG" 2>/dev/null || ofx_log WARN "Failed to re-enable $MODULE_NAME after update"
            fi
            rm -f "$SWAP_JOURNAL"
            UPDATE_APPLIED_COUNT=$((UPDATE_APPLIED_COUNT + 1))
            ofx_log INFO "Applied staged update for $MODULE_NAME"
        else
            UPDATE_FAILED=true
            ofx_log ERROR "Failed to apply staged update for $MODULE_NAME. Rolling back previous payload"
            if [ ! -e "$original_dir" ] && [ -e "$SWAP_BACKUP_DIR" ]; then
                if mv "$SWAP_BACKUP_DIR" "$original_dir"; then
                    ofx_log INFO "Rolled back previous payload for $MODULE_NAME"
                else
                    ofx_log ERROR "Failed to roll back previous payload for $MODULE_NAME"
                fi
            fi
            if [ "$MODULE_WAS_DISABLED" = false ]; then
                rm -f "$MODULE_DISABLE_FLAG" 2>/dev/null || ofx_log WARN "Failed to re-enable $MODULE_NAME after rollback"
            fi
            rm -f "$SWAP_JOURNAL"
        fi
    fi
done

UPDATE_PENDING_COUNT=$((UPDATE_SEEN_COUNT - UPDATE_REMOVED_COUNT))
if [ "$UPDATE_FAILED" = true ]; then
    ofx_log WARN "Applied $UPDATE_APPLIED_COUNT of $UPDATE_PENDING_COUNT staged update(s)"
elif [ "$UPDATE_PENDING_COUNT" -gt 0 ]; then
    ofx_log INFO "Applied $UPDATE_APPLIED_COUNT staged update(s)"
fi
if [ "$UPDATE_REMOVED_COUNT" -gt 0 ]; then
    ofx_log INFO "Removed $UPDATE_REMOVED_COUNT stale staged update(s)"
fi

# Cleanup orphaned/skip_mount modules from image
REMOVED_COUNT=0

# Hooks run from /data/adb/modules, so the metadata dir is ready here
for module_dir in "$OFX_MNT_DIR"/*; do
    [ -d "$module_dir" ] || continue

    MODULE_NAME=$(basename "$module_dir")
    case "$MODULE_NAME" in
        lost+found|*_update|*_update.tmp|*_update.old) continue ;;
    esac

    METADATA_PATH="$MODULE_METADATA_DIR/$MODULE_NAME"
    PENDING_PATH="/data/adb/modules_update/$MODULE_NAME"
    SHOULD_REMOVE=false
    REMOVE_REASON=""

    # A module with a pending update is not orphaned
    if [ ! -d "$METADATA_PATH" ] && [ ! -d "$PENDING_PATH" ]; then
        SHOULD_REMOVE=true
        REMOVE_REASON="no metadata"
    # Check if module has skip_mount flag
    elif [ -f "$METADATA_PATH/skip_mount" ]; then
        SHOULD_REMOVE=true
        REMOVE_REASON="skip_mount enabled"
    fi

    if [ "$SHOULD_REMOVE" = true ]; then
        ofx_log INFO "Removing $MODULE_NAME from image ($REMOVE_REASON)"
        if rm -rf "$module_dir"; then
            REMOVED_COUNT=$((REMOVED_COUNT + 1))
            ofx_log INFO "Removed $MODULE_NAME from image"
        else
            ofx_log WARN "Failed to remove $MODULE_NAME from image ($REMOVE_REASON)"
        fi
    fi
done

if [ $REMOVED_COUNT -gt 0 ]; then
    ofx_log INFO "Cleaned $REMOVED_COUNT stale module(s) from image"
fi

# Apply SELinux contexts for .rw partition structures
if [ -d "$OFX_RW_ROOT" ]; then
    for part in $OFX_PARTITIONS; do
        PART_DIR="$OFX_RW_ROOT/$part"
        REFERENCE_PATH="/$part"
        if [ -d "$PART_DIR" ] && [ -e "$REFERENCE_PATH" ]; then
            chcon --reference="$REFERENCE_PATH" "$PART_DIR" 2>/dev/null
            UPPER_DIR="$PART_DIR/upperdir"
            if [ -d "$UPPER_DIR" ]; then
                chcon --reference="$PART_DIR" "$UPPER_DIR" 2>/dev/null
            fi
            WORK_DIR="$PART_DIR/workdir"
            if [ -d "$WORK_DIR" ]; then
                chcon --reference="$PART_DIR" "$WORK_DIR" 2>/dev/null
            fi
        fi
    done
fi

# Set dual-directory environment variables
export MODULE_CONTENT_DIR="$OFX_MNT_DIR"

# Execute the mount binary and inject its output directly into the unified log file
MOUNT_EXIT_CODE=0
"$BINARY" >> "$OFX_LOG_FILE" 2>&1 || MOUNT_EXIT_CODE=$?

if [ "$MOUNT_EXIT_CODE" -ne 0 ]; then
    ofx_log ERROR "Mount failed with exit code $MOUNT_EXIT_CODE"
    ofx_log INFO "Continuing with live mount inspection after mount failure"
fi

# Build the module.prop summary in Rust from live mounts and mount-result.json
DESC_EXIT_CODE=0
DESC_LINE=$("$BINARY" inspect --desc 2>>"$OFX_LOG_FILE") || DESC_EXIT_CODE=$?
if [ "$DESC_EXIT_CODE" -eq 0 ] && [ -n "$DESC_LINE" ]; then
    OFX_DESC_PARTS="$DESC_LINE"
else
    ofx_log ERROR "Live mount inspection failed (exit code $DESC_EXIT_CODE)"
fi

if [ "$MOUNT_EXIT_CODE" -ne 0 ]; then
    case "$OFX_DESC_PARTS" in
        *"| Mount:"*) ;;
        *) OFX_DESC_PARTS="$OFX_DESC_PARTS | Mount: Failed" ;;
    esac
fi
[ "$UPDATE_FAILED" = true ] && OFX_DESC_PARTS="$OFX_DESC_PARTS | Update: Failed"

FINAL_EXIT_CODE=0
if [ "$MOUNT_EXIT_CODE" -ne 0 ] || [ "$DESC_EXIT_CODE" -ne 0 ] || [ "$UPDATE_FAILED" = true ]; then
    FINAL_EXIT_CODE=1
fi
exit "$FINAL_EXIT_CODE"
