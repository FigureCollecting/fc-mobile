#!/bin/sh
# What the app may offer, chosen at container start and read by the app while it runs (src/config/serverFeatures.ts):
# /features.json. A restart of the same image with another value switches it; no build is needed.
#   SIGN_OUT_EVERYWHERE=1   Profile shows "Sign Out Everywhere"
#   PICTURE_SIZES=1         the app asks for photos by size (src/media/sizes.ts): only once the image address takes their paths
#   anything else           it does not (default): unlike HOLDING, a typo must not keep the app from being served
# Written to /tmp, the only writable path, as one location that default.conf includes.
# FC_MODE_DIR exists for the unit test only; default.conf always reads /tmp/fc-mode.
set -eu
dir="${FC_MODE_DIR:-/tmp/fc-mode}"
mkdir -p "$dir"
case "${SIGN_OUT_EVERYWHERE:-0}" in
  1) everywhere=true; said=on ;;
  *) everywhere=false; said=off ;;
esac
case "${PICTURE_SIZES:-0}" in
  1) sizes=true; sizes_said=on ;;
  *) sizes=false; sizes_said=off ;;
esac
printf 'location = /features.json { default_type application/json; return 200 '\''{"signOutEverywhere":%s,"pictureSizes":%s}'\''; }\n' "$everywhere" "$sizes" > "$dir/features.conf"
echo "$0: SIGN_OUT_EVERYWHERE is $said"
echo "$0: PICTURE_SIZES is $sizes_said"
