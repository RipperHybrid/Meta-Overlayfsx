#!/system/bin/sh
############################################
# overlayfsx utils.sh
# Shared utility functions for module management
############################################

OFX_LOG_ROOT="/data/adb/overlayfsx"
OFX_LOG_DIR="$OFX_LOG_ROOT/logs"
OFX_MODULE_PROP="/data/adb/modules/meta-overlayfsx/module.prop"
OFX_LOG_BOOT_MARKER="$OFX_LOG_ROOT/log.boot"

ofx_log_name() {
    [ -f "$OFX_MODULE_PROP" ] || return 0
    grep -m1 -E '^[[:space:]]*log=' "$OFX_MODULE_PROP" 2>/dev/null | cut -d'=' -f2- | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e 's/\r$//'
}

ofx_log_path() {
    local name
    name=$(ofx_log_name)
    [ -n "$name" ] && [ "$name" != "none" ] || return 0
    printf '%s/%s' "$OFX_LOG_DIR" "$name"
}

ofx_log_is_valid() {
    local name="$1"
    local suffix
    case "$name" in
        overlayfsx-[0-9][0-9]-[0-9][0-9]-[0-9][0-9]-[0-9][0-9]-*.log) ;;
        *) return 1 ;;
    esac
    suffix="${name%.log}"
    suffix="${suffix##*-}"
    case "$suffix" in ''|*[!0-9]*) return 1 ;; esac
    [ -s "$OFX_LOG_DIR/$name" ]
}

ofx_rotate_logs() {
    mkdir -p "$OFX_LOG_DIR" || return 1

    local last_n=0 next_n current_name f n keep=5
    for f in "$OFX_LOG_DIR"/overlayfsx-*-*-*-*-*.log; do
        [ -f "$f" ] || continue
        n="${f%.log}"
        n="${n##*-}"
        case "$n" in ''|*[!0-9]*) continue ;; esac
        [ "$n" -gt "$last_n" ] && last_n="$n"
    done

    next_n=$((last_n + 1))
    current_name="overlayfsx-$(date '+%H-%M-%S-%d')-$next_n.log"
    : > "$OFX_LOG_DIR/$current_name"

    if [ -f "$OFX_MODULE_PROP" ]; then
        if grep -qE '^[[:space:]]*log=' "$OFX_MODULE_PROP"; then
            sed -i -E "s~^[[:space:]]*log=.*~log=$current_name~" "$OFX_MODULE_PROP"
        else
            printf '\nlog=%s\n' "$current_name" >> "$OFX_MODULE_PROP"
        fi
    fi

    for f in "$OFX_LOG_DIR"/overlayfsx-*-*-*-*-*.log; do
        [ -f "$f" ] || continue
        n="${f%.log}"
        n="${n##*-}"
        case "$n" in ''|*[!0-9]*) continue ;; esac
        [ "$n" -le $((next_n - keep)) ] && rm -f "$f"
    done
}

ofx_ensure_current_log() {
    local boot_id last_boot
    boot_id=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null)
    [ -n "$boot_id" ] || boot_id=$(grep -m1 '^btime ' /proc/stat 2>/dev/null | cut -d' ' -f2)
    [ -n "$boot_id" ] || boot_id=$(date '+%Y%m%d%H%M%S')
    last_boot=$(cat "$OFX_LOG_BOOT_MARKER" 2>/dev/null)
    [ "$last_boot" = "$boot_id" ] && return 0
    ofx_rotate_logs || return 0
    printf '%s' "$boot_id" > "$OFX_LOG_BOOT_MARKER"
}

# Unified smart logger (Handles level switching dynamically)
ofx_log() {
    local log_file
    log_file=$(ofx_log_path)
    if [ "$#" -eq 2 ]; then
        local level="$1"
        local msg="$2"
        echo "- $msg"
        case "$level" in
            INFO|WARN|ERROR)
                [ -n "$log_file" ] || return 0
                mkdir -p "$OFX_LOG_DIR" || return 0
                [ ! -f "$log_file" ] && touch "$log_file"
                echo "[$level overlayfsx::script] $msg" >> "$log_file"
                ;;
        esac
    else
        echo "- $1"
    fi
}

# APatch declares magisk_file but never assigns it, so it needs system_file
ofx_image_context() {
    if [ -e /data/adb/apd ]; then
        echo "system_file"
    elif command -v ksud >/dev/null 2>&1 || [ -x /data/adb/ksud ] || [ -x /data/adb/ksu/bin/ksud ]; then
        echo "ksu_file"
    else
        echo "magisk_file"
    fi
}

ofx_valid_module_id() {
    [ -n "$1" ] || return 1
    [ "${#1}" -le 64 ] || return 1
    case "$1" in
        *[!A-Za-z0-9._-]*|[!A-Za-z0-9]*|*..*) return 1 ;;
    esac
    return 0
}

# Extract property value from file
ofx_get_prop() {
    local prop="$1"
    local target_file="$2"
    local value

    if [ ! -f "$target_file" ]; then
        printf 'unknown'
        return
    fi

    value=$(grep -m1 -E "^[[:space:]]*$prop=" "$target_file" 2>/dev/null | cut -d'=' -f2-)
    if [ -n "$value" ]; then
        printf '%s' "$value" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e 's/\r$//'
    else
        printf 'unknown'
    fi
}

# Safely modify module properties without breaking line structures
ofx_modify_prop() {
    local prop_key="$1"
    local prop_value="$2"
    local target_file="${3:-$MODDIR/module.prop}"

    if [ ! -f "$target_file" ]; then
        ofx_log ERROR "File $target_file not found"
        return 1
    fi

    if grep -q "^$prop_key=" "$target_file"; then
        local safe_value=$(printf '%s\n' "$prop_value" | sed -e 's/\\/\\\\/g' -e 's/[~&]/\\&/g')
        sed -i "s~^$prop_key=.*~$prop_key=$safe_value~" "$target_file" || {
            ofx_log ERROR "Failed to set $prop_key in $(basename "$target_file")"
            return 1
        }

        if [ "$prop_key" != "description" ]; then
            ofx_log INFO "Set $prop_key to $prop_value in $(basename "$target_file")"
        fi
    else
        printf '\n%s=%s\n' "$prop_key" "$prop_value" >> "$target_file" || {
            ofx_log ERROR "Failed to add $prop_key to $(basename "$target_file")"
            return 1
        }
        if [ "$prop_key" != "description" ]; then
            ofx_log INFO "Added $prop_key to $(basename "$target_file")"
        fi
    fi
}

ofx_sync() {
    command -v sync >/dev/null 2>&1 || return 0
    sync
}

# Busybox losetup lacks --show, so attach the free device explicitly
ofx_attach_image_loop() {
    local img="$1"
    local loopdev err
    OFX_LOOPDEV=""
    OFX_LOOP_ERROR=""

    err=$(losetup -f 2>&1) || {
        OFX_LOOP_ERROR=$(printf '%s\n' "$err" | head -n 1)
        [ -n "$OFX_LOOP_ERROR" ] || OFX_LOOP_ERROR="no free loop device"
        return 1
    }
    loopdev=$(printf '%s\n' "$err" | head -n 1)
    [ -n "$loopdev" ] || {
        OFX_LOOP_ERROR="no free loop device"
        return 1
    }
    if ! err=$(losetup "$loopdev" "$img" 2>&1); then
        OFX_LOOP_ERROR=$(printf '%s\n' "$err" | head -n 1)
        [ -n "$OFX_LOOP_ERROR" ] || OFX_LOOP_ERROR="failed to attach loop device"
        return 1
    fi
    OFX_LOOPDEV="$loopdev"
    return 0
}

# Retry ext4 loop mount and optionally verify by unmounting right away
ofx_mount_image_with_retry() {
    local img="$1"
    local mnt="$2"
    local opts="$3"
    local label="$4"
    local verify_only="$5"
    local attempt loopdev mount_err
    OFX_LOOPDEV=""
    OFX_LAST_MOUNT_ERROR=""
    OFX_LAST_MOUNT_RETRIES=0
    OFX_LAST_MOUNT_ATTEMPTS=3

    if [ -z "$img" ] || [ -z "$mnt" ]; then
        OFX_LAST_MOUNT_ERROR="missing image or mount path"
        return 1
    fi
    if [ ! -f "$img" ]; then
        OFX_LAST_MOUNT_ERROR="image not found"
        return 1
    fi

    attempt=0
    while [ "$attempt" -lt "$OFX_LAST_MOUNT_ATTEMPTS" ]; do
        attempt=$((attempt + 1))
        if [ "$attempt" -gt 1 ]; then
            chcon "u:object_r:$(ofx_image_context):s0" "$img" 2>/dev/null || true
        fi
        if ! mkdir -p "$mnt"; then
            OFX_LAST_MOUNT_ERROR="failed to create mount point"
            OFX_LAST_MOUNT_RETRIES=$attempt
            ofx_log WARN "$label attempt $attempt of $OFX_LAST_MOUNT_ATTEMPTS failed: $OFX_LAST_MOUNT_ERROR"
            [ "$attempt" -lt "$OFX_LAST_MOUNT_ATTEMPTS" ] && sleep 1
            continue
        fi
        if ! ofx_attach_image_loop "$img"; then
            OFX_LAST_MOUNT_ERROR="${OFX_LOOP_ERROR:-failed to attach loop device}"
        elif mount_err=$(mount -t ext4 -o "$opts" "$OFX_LOOPDEV" "$mnt" 2>&1); then
            loopdev="$OFX_LOOPDEV"
            if [ "$verify_only" = "true" ]; then
                if umount "$mnt" >/dev/null 2>&1 || umount -l "$mnt" >/dev/null 2>&1; then
                    OFX_LAST_MOUNT_ERROR=""
                    losetup -d "$loopdev" 2>/dev/null || true
                    OFX_LOOPDEV=""
                    rmdir "$mnt" 2>/dev/null || true
                    return 0
                fi
                OFX_LAST_MOUNT_ERROR="failed to unmount verification mount"
            else
                OFX_LAST_MOUNT_ERROR=""
                return 0
            fi
        else
            OFX_LAST_MOUNT_ERROR=$(printf '%s\n' "$mount_err" | head -n 1)
            [ -n "$OFX_LAST_MOUNT_ERROR" ] || OFX_LAST_MOUNT_ERROR="mount failed"
        fi
        OFX_LAST_MOUNT_RETRIES=$attempt
        ofx_log WARN "$label attempt $attempt of $OFX_LAST_MOUNT_ATTEMPTS failed: $OFX_LAST_MOUNT_ERROR"
        [ -n "$OFX_LOOPDEV" ] && losetup -d "$OFX_LOOPDEV" 2>/dev/null || true
        OFX_LOOPDEV=""
        [ "$verify_only" = "true" ] && rmdir "$mnt" 2>/dev/null || true
        [ "$attempt" -lt "$OFX_LAST_MOUNT_ATTEMPTS" ] && sleep 1
    done
    OFX_LOOPDEV=""
    return 1
}

# Mount an ext4 image read-write with retries
ofx_mount_image_rw() {
    local rc=0
    ofx_mount_image_with_retry "$1" "$2" "rw,noatime" "Image mount" "false" || rc=$?
    OFX_MOUNT_ERROR="$OFX_LAST_MOUNT_ERROR"
    OFX_MOUNT_RETRIES="$OFX_LAST_MOUNT_RETRIES"
    OFX_MOUNT_ATTEMPTS="$OFX_LAST_MOUNT_ATTEMPTS"
    return "$rc"
}

# Mount ext4 image if not already mounted
ofx_ensure_image_mounted() {
    if ! mountpoint -q "$OFX_MNT_DIR" 2>/dev/null; then
        if ! chcon "u:object_r:$(ofx_image_context):s0" "$OFX_IMG_FILE"; then
            ofx_log WARN "Failed to set image SELinux context before mount"
        fi
        if ! ofx_mount_image_rw "$OFX_IMG_FILE" "$OFX_MNT_DIR"; then
            ofx_log ERROR "Failed to mount modules image${OFX_MOUNT_ERROR:+: $OFX_MOUNT_ERROR}"
            exit 1
        fi
    fi
}

ofx_verify_image_ro() {
    local rc=0
    ofx_mount_image_with_retry "$1" "$2" "ro,noatime" "Image verification" "true" || rc=$?
    OFX_VERIFY_ERROR="$OFX_LAST_MOUNT_ERROR"
    OFX_VERIFY_RETRIES="$OFX_LAST_MOUNT_RETRIES"
    OFX_VERIFY_ATTEMPTS="$OFX_LAST_MOUNT_ATTEMPTS"
    return "$rc"
}

# Determine whether this module should be moved into the ext4 image
ofx_module_requires_overlay_move() {
    local quiet="${1:-}"
    if [ -f "$MODPATH/skip_mount" ]; then
        [ "$quiet" = "quiet" ] || ofx_log INFO "skip_mount set for $MODID, keeping files in module directory"
        return 1
    fi

    for part in system vendor product system_ext odm oem; do
        if [ -d "$MODPATH/$part" ]; then
            return 0
        fi
    done

    [ "$quiet" = "quiet" ] || ofx_log INFO "No overlay payload found for $MODID"
    return 1
}

# Copy SELinux contexts from src tree to destination by mirroring each entry
ofx_copy_selinux_contexts() {
    command -v chcon >/dev/null 2>&1 || return 0

    SRC="$1"
    DST="$2"
    OFX_CONTEXT_TOTAL=0
    OFX_CONTEXT_FAILED=0

    if [ -z "$SRC" ] || [ -z "$DST" ] || [ ! -e "$SRC" ] || [ ! -e "$DST" ]; then
        return 0
    fi

    local tmp_list
    local tmp_dir="${TMPDIR:-/data/local/tmp}"
    mkdir -p "$tmp_dir" 2>/dev/null || true
    tmp_list=$(mktemp "$tmp_dir/overlayfsx_ctx.XXXXXX" 2>/dev/null) || tmp_list=$(mktemp 2>/dev/null) || {
        OFX_CONTEXT_FAILED=1
        return 1
    }

    # Copy context for the root directory
    OFX_CONTEXT_TOTAL=$((OFX_CONTEXT_TOTAL + 1))
    CHCON_FLAG=""
    if [ -L "$SRC" ]; then
        CHCON_FLAG="-h"
    fi
    if ! chcon $CHCON_FLAG --reference="$SRC" "$DST" 2>/dev/null; then
        OFX_CONTEXT_FAILED=$((OFX_CONTEXT_FAILED + 1))
    fi

    # Copy contexts for all subdirectories and files
    find "$SRC" -print 2>/dev/null > "$tmp_list"
    while IFS= read -r PATH_SRC; do
        [ -z "$PATH_SRC" ] && continue
        if [ "$PATH_SRC" = "$SRC" ]; then
            continue
        fi
        REL_PATH="${PATH_SRC#"${SRC}/"}"
        PATH_DST="$DST/$REL_PATH"
        if [ -e "$PATH_DST" ] || [ -L "$PATH_DST" ]; then
            OFX_CONTEXT_TOTAL=$((OFX_CONTEXT_TOTAL + 1))
            CHCON_FLAG=""
            if [ -L "$PATH_SRC" ]; then
                CHCON_FLAG="-h"
            fi
            if ! chcon $CHCON_FLAG --reference="$PATH_SRC" "$PATH_DST" 2>/dev/null; then
                OFX_CONTEXT_FAILED=$((OFX_CONTEXT_FAILED + 1))
            fi
        fi
    done < "$tmp_list"
    rm -f "$tmp_list"

    [ "$OFX_CONTEXT_FAILED" -eq 0 ]
}

# Check for file conflicts with other installed modules
ofx_check_conflicts() {
    ofx_log INFO "Checking file conflicts for $MODID"
    local temp_conflicts
    temp_conflicts=$(mktemp /data/local/tmp/overlayfsx_conflicts.XXXXXX) || {
        ofx_log ERROR "Failed to create conflict scratch file for $MODID"
        return 1
    }

    find "$MODPATH" -type f 2>/dev/null | while IFS= read -r FILE; do
        REL_PATH="${FILE#"$MODPATH/"}"

        case "$REL_PATH" in
            system/*|vendor/*|product/*|system_ext/*|odm/*|oem/*)
                for OTHER_MOD_DIR in "$OFX_MNT_DIR"/*/; do
                    [ ! -d "$OTHER_MOD_DIR" ] && continue

                    OTHER_MOD="$(basename "$OTHER_MOD_DIR")"

                    [ "$OTHER_MOD" = "$MODID" ] && continue
                    [ "$OTHER_MOD" = "lost+found" ] && continue
                    ofx_valid_module_id "$OTHER_MOD" || continue
                    # Temp-dir skip list follows rayrzy's Meta-Overlayfsx pull request #1
                    case "$OTHER_MOD" in
                        *_update|*_update.tmp|*_update.old) continue ;;
                    esac

                    if [ -f "$OTHER_MOD_DIR/$REL_PATH" ]; then
                        FILENAME="$(basename "$REL_PATH")"
                        echo "$OTHER_MOD|$FILENAME" >> "$temp_conflicts"
                    fi
                done
                ;;
        esac
    done

    if [ -s "$temp_conflicts" ]; then
        local conflict_mods conflict_count
        conflict_mods=$(awk -F'|' '!seen[$1]++ { mods = mods ? mods ", " $1 : $1; count++ } END { print mods }' "$temp_conflicts")
        conflict_count=$(awk -F'|' '!seen[$0]++ { count++ } END { print count + 0 }' "$temp_conflicts")
        OFX_CONFLICT_SUMMARY="$conflict_count path(s) with $conflict_mods"
        ofx_log WARN "⚠️ $MODID conflicts on $OFX_CONFLICT_SUMMARY. Keep one module or change mount order in OverlayFSx."

        awk -F'|' '{
            mod=$1
            file=$2
            if (!seen[mod, file]) {
                seen[mod, file] = 1
                count[mod]++
                if (count[mod] <= 3) {
                    files_arr[mod, count[mod]] = file
                }
            }
        } END {
            for (mod in count) {
                print "Conflict detail: " mod " (" count[mod] " file(s))"
                for (i = 1; i <= count[mod] && i <= 3; i++) {
                    print "  " files_arr[mod, i]
                }
                if (count[mod] > 3) {
                    print "  and " (count[mod] - 3) " more"
                }
            }
        }' "$temp_conflicts" | while IFS= read -r log_line; do
            ofx_log WARN "$log_line"
        done
    else
        OFX_CONFLICT_SUMMARY=""
        ofx_log INFO "No file conflicts found for $MODID"
    fi
    rm -f "$temp_conflicts"
}

# Atomic staging adapted from zwz211123's Meta-Overlayfsx pull request #3
# Post-installation: stage module payload securely
ofx_post_install_to_image() {
    if ! ofx_valid_module_id "$MODID"; then
        ofx_log ERROR "Invalid module ID: $MODID"
        return 1
    fi

    if [ -d "$OFX_MNT_DIR" ]; then
        chmod 755 "$OFX_MNT_DIR" 2>/dev/null || true
    fi

    ofx_log INFO "Staging $MODID for next boot"
    OFX_MOD_IMG_DIR="$OFX_MNT_DIR/${MODID}_update"
    OFX_STAGING_DIR="$OFX_MNT_DIR/${MODID}_update.tmp"
    OFX_PREVIOUS_DIR="$OFX_MNT_DIR/${MODID}_update.old"

    # Refuse to start when the image cannot hold the whole payload
    local need_kb=0 part_kb free_kb
    for partition in system vendor product system_ext odm oem; do
        [ -d "$MODPATH/$partition" ] || continue
        part_kb=$(du -sk "$MODPATH/$partition" 2>/dev/null | awk '{print $1}')
        [ -n "$part_kb" ] || continue
        need_kb=$((need_kb + part_kb))
    done
    free_kb=$(df -k "$OFX_MNT_DIR" 2>/dev/null | awk 'NR==2 {print $4}')
    if [ -n "$free_kb" ] && [ "$need_kb" -gt "$free_kb" ]; then
        ofx_log ERROR "Not enough space for $MODID (need ${need_kb}K, free ${free_kb}K)"
        return 1
    fi

    # An interrupted publish can leave .old behind
    # Recover it only when the _update slot is empty
    if { [ -e "$OFX_PREVIOUS_DIR" ] || [ -L "$OFX_PREVIOUS_DIR" ]; } &&
       [ ! -e "$OFX_MOD_IMG_DIR" ] && [ ! -L "$OFX_MOD_IMG_DIR" ]; then
        ofx_log WARN "Recovering interrupted staged update for $MODID"
        mv "$OFX_PREVIOUS_DIR" "$OFX_MOD_IMG_DIR" || {
            ofx_log ERROR "Failed to recover previous staged update for $MODID"
            return 1
        }
    fi

    rm -rf "$OFX_STAGING_DIR" || {
        ofx_log ERROR "Failed to clean incomplete staging data for $MODID"
        return 1
    }
    rm -rf "$OFX_PREVIOUS_DIR" || {
        ofx_log ERROR "Failed to clean previous staging data for $MODID"
        return 1
    }
    mkdir -p "$OFX_STAGING_DIR" || {
        ofx_log ERROR "Failed to create staging directory for $MODID"
        return 1
    }
    chmod 755 "$OFX_STAGING_DIR" 2>/dev/null || true

    local total_src_files=0 total_src_dirs=0 total_dst_files=0 total_dst_dirs=0
    local total_context_failed=0 total_context_checks=0
    for partition in system vendor product system_ext odm oem; do
        SRC_DIR="$MODPATH/$partition"
        if [ -d "$SRC_DIR" ]; then
            local src_files src_dirs dst_files dst_dirs
            src_files=$(find "$SRC_DIR" ! -type d 2>/dev/null | wc -l | tr -d ' ')
            src_dirs=$(find "$SRC_DIR" -type d 2>/dev/null | wc -l | tr -d ' ')

            # The staging dir is not mounted, so a full recursive copy is safe
            cp -af "$SRC_DIR" "$OFX_STAGING_DIR/" || {
                ofx_log ERROR "Copy failed for $MODID/$partition. Staged update discarded."
                rm -rf "$OFX_STAGING_DIR"
                return 1
            }

            DEST_DIR="$OFX_STAGING_DIR/$partition"
            dst_files=$(find "$DEST_DIR" ! -type d 2>/dev/null | wc -l | tr -d ' ')
            dst_dirs=$(find "$DEST_DIR" -type d 2>/dev/null | wc -l | tr -d ' ')

            if [ "$src_files" != "$dst_files" ] || [ "$src_dirs" != "$dst_dirs" ]; then
                ofx_log ERROR "Copy verification failed for $MODID/$partition (entries $src_files->$dst_files dirs $src_dirs->$dst_dirs)"
                rm -rf "$OFX_STAGING_DIR"
                return 1
            fi

            ofx_copy_selinux_contexts "$SRC_DIR" "$DEST_DIR" || {
                ofx_log ERROR "SELinux context copy failed for $MODID/$partition"
                rm -rf "$OFX_STAGING_DIR"
                return 1
            }
            if [ "${OFX_CONTEXT_FAILED:-0}" -gt 0 ]; then
                ofx_log ERROR "SELinux context copy failed for $MODID/$partition ($OFX_CONTEXT_FAILED/$OFX_CONTEXT_TOTAL)"
                rm -rf "$OFX_STAGING_DIR"
                return 1
            fi

            local replace_count=0
            while IFS= read -r replace_file; do
                [ -z "$replace_file" ] && continue
                local replace_rel replace_dir
                replace_rel="${replace_file#"$SRC_DIR"/}"
                replace_dir="$DEST_DIR/${replace_rel%/.replace}"
                [ "$replace_dir" = "$DEST_DIR/$replace_rel" ] && replace_dir="$DEST_DIR"
                if [ -d "$replace_dir" ]; then
                    mkdir -p "$replace_dir"
                    setfattr -n trusted.overlay.opaque -v y "$replace_dir" 2>/dev/null || true
                    replace_count=$((replace_count + 1))
                fi
            done <<EOF_REPLACE
$(find "$SRC_DIR" -type f -name '.replace' 2>/dev/null)
EOF_REPLACE
            if [ "$replace_count" -gt 0 ]; then
                ofx_log INFO "Applied opaque markers for $MODID/$partition ($replace_count .replace)"
            fi

            total_src_files=$((total_src_files + src_files))
            total_src_dirs=$((total_src_dirs + src_dirs))
            total_dst_files=$((total_dst_files + dst_files))
            total_dst_dirs=$((total_dst_dirs + dst_dirs))
            total_context_failed=$((total_context_failed + ${OFX_CONTEXT_FAILED:-0}))
            total_context_checks=$((total_context_checks + ${OFX_CONTEXT_TOTAL:-0}))
        fi
    done

    if [ "$total_src_files" != "$total_dst_files" ] || [ "$total_src_dirs" != "$total_dst_dirs" ]; then
        ofx_log ERROR "Copy verification failed for $MODID ($total_src_files->$total_dst_files files, $total_src_dirs->$total_dst_dirs dirs)"
        rm -rf "$OFX_STAGING_DIR"
        return 1
    fi

    # A directory cannot rename over an existing one
    # Move the live slot aside before publishing the new one
    if [ -e "$OFX_MOD_IMG_DIR" ] || [ -L "$OFX_MOD_IMG_DIR" ]; then
        mv "$OFX_MOD_IMG_DIR" "$OFX_PREVIOUS_DIR" || {
            ofx_log ERROR "Failed to replace previous staged update for $MODID"
            rm -rf "$OFX_STAGING_DIR"
            return 1
        }
    fi

    if ! mv "$OFX_STAGING_DIR" "$OFX_MOD_IMG_DIR"; then
        ofx_log ERROR "Failed to stage $MODID"
        if [ -e "$OFX_PREVIOUS_DIR" ] || [ -L "$OFX_PREVIOUS_DIR" ]; then
            mv "$OFX_PREVIOUS_DIR" "$OFX_MOD_IMG_DIR" || ofx_log ERROR "Failed to restore previous staged update for $MODID"
        fi
        rm -rf "$OFX_STAGING_DIR"
        return 1
    fi

    rm -rf "$OFX_PREVIOUS_DIR"
    return 0
}

ofx_chooseport() {
  # Original idea by chainfire and ianmacd @xda-developers
  local delay="${1:-10}"
  local retry_count=0
  local max_retries=2
  local max_checks=$((delay * 2 + 4))
  local events_file pid count
  [ -n "$TMPDIR" ] || TMPDIR="/data/local/tmp"
  mkdir -p "$TMPDIR"
  events_file="$TMPDIR/events"
  while [ "$retry_count" -le "$max_retries" ]; do
    : > "$events_file"
    timeout "$delay" /system/bin/getevent -lqc 1 > "$events_file" 2>&1 &
    pid=$!
    count=0
    while kill -0 "$pid" 2>/dev/null || [ -s "$events_file" ]; do
      if grep -q 'KEY_VOLUMEUP *DOWN' "$events_file"; then
        kill "$pid" 2>/dev/null || true
        wait "$pid" 2>/dev/null || true
        rm -f "$events_file"
        return 0
      elif grep -q 'KEY_VOLUMEDOWN *DOWN' "$events_file"; then
        kill "$pid" 2>/dev/null || true
        wait "$pid" 2>/dev/null || true
        rm -f "$events_file"
        return 1
      fi
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.5
      count=$((count + 1))
      [ "$count" -gt "$max_checks" ] && break
    done
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
    retry_count=$((retry_count + 1))
    if [ "$retry_count" -gt "$max_retries" ]; then
      rm -f "$events_file"
      echo "Volume key not detected after $max_retries attempts. Using default choice: no"
      return 1
    fi
    echo "Volume key not detected. Attempt $retry_count of $max_retries"
  done
  rm -f "$events_file"
  return 1
} 2>/dev/null