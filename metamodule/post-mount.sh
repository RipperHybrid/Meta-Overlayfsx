#!/system/bin/sh
############################################
# overlayfsx post-mount.sh
############################################

OFX_OFMOUNT="/data/adb/metamodule/ofmount"
OFX_OFMOUNT_CLAIM="/data/adb/metamodule/ofmount.claim"
mv "$OFX_OFMOUNT" "$OFX_OFMOUNT_CLAIM" 2>/dev/null || exit 0
rm -f "$OFX_OFMOUNT_CLAIM"

# Nuke the ext4 sysfs trace for the active loop mount
# Must use the canonical physical path, not the symlink
OFX_KSUD=""
if command -v ksud >/dev/null 2>&1; then
    OFX_KSUD=$(command -v ksud)
elif [ -x /data/adb/ksud ]; then
    OFX_KSUD="/data/adb/ksud"
elif [ -x /data/adb/ksu/bin/ksud ]; then
    OFX_KSUD="/data/adb/ksu/bin/ksud"
fi

if [ -n "$OFX_KSUD" ]; then
    "$OFX_KSUD" kernel nuke-ext4-sysfs /data/adb/modules/meta-overlayfsx/mnt
fi