#!/usr/bin/env bash
set -euo pipefail

P=$(cd "$(dirname "$0")" && pwd)
SDK=${ANDROID_SDK_ROOT:-${ANDROID_HOME:-/workspace/env/android-sdk}}
BT="$SDK/build-tools/${BUILD_TOOLS_VERSION:-34.0.0}"
AJ="$SDK/platforms/android-34/android.jar"
KS=${KS:-/workspace/pet-android/pet.keystore}
KS_PASS=${KS_PASS:-xiaoban}
export KS_PASS
export KEY_PASS=${KEY_PASS:-$KS_PASS}

[[ -r "$KS" && -r "$AJ" ]] || { echo '缺少签名文件或 Android 34 SDK' >&2; exit 1; }
mkdir -p "$P/build"
OUT=$(mktemp -d "$P/build/apk.XXXXXXXX")
trap 'rm -rf -- "$OUT"' EXIT
mkdir -p "$OUT/gen" "$OUT/classes" "$OUT/dex"

native_tool() {
  local name=$1
  shift
  if [[ $(uname -m) == aarch64 && -x $(command -v qemu-x86_64-static || true) &&
        -d "${QEMU_LD_PREFIX:-/workspace/env/amd64root}" ]]; then
    QEMU_LD_PREFIX="${QEMU_LD_PREFIX:-/workspace/env/amd64root}" qemu-x86_64-static "$BT/$name" "$@"
  else
    "$BT/$name" "$@"
  fi
}

native_tool aapt2 compile --dir "$P/res" -o "$OUT/res.zip"
native_tool aapt2 link -o "$OUT/base.apk" -I "$AJ" --manifest "$P/AndroidManifest.xml" \
  -R "$OUT/res.zip" -A "$P/assets" --java "$OUT/gen" --auto-add-overlay

mapfile -d '' src < <(find "$P/src" "$OUT/gen" -name '*.java' -print0)
compiler=(javac)
if ! command -v javac >/dev/null; then compiler=(java -m jdk.compiler/com.sun.tools.javac.Main); fi
"${compiler[@]}" -encoding UTF-8 -parameters -source 8 -target 8 -Xlint:-options -bootclasspath "$BT/core-lambda-stubs.jar:$AJ" -d "$OUT/classes" "${src[@]}"
mapfile -d '' classes < <(find "$OUT/classes" -name '*.class' -print0)
"$BT/d8" --lib "$AJ" --min-api 26 --output "$OUT/dex" "${classes[@]}"
(cd "$OUT/dex" && zip -q "$OUT/base.apk" classes*.dex)
native_tool zipalign -f 4 "$OUT/base.apk" "$OUT/aligned.apk"
"$BT/apksigner" sign --ks "$KS" --ks-pass env:KS_PASS --key-pass env:KEY_PASS \
  --v4-signing-enabled false --out "$OUT/signed.apk" "$OUT/aligned.apk"
"$BT/apksigner" verify --print-certs "$OUT/signed.apk"
native_tool zipalign -c 4 "$OUT/signed.apk"
mv -f "$OUT/signed.apk" "$P/xiaoban-tools.apk"
echo "BUILD OK  $P/xiaoban-tools.apk"
