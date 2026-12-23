#!/bin/bash
set -e
SDK=/workspace/env/android-sdk
BT=$SDK/build-tools/34.0.0
AJ=$SDK/platforms/android-34/android.jar
P=/workspace/phone-tools
OUT=$P/build
KS=${KS:-/workspace/pet-android/pet.keystore}
KS_PASS=${KS_PASS:-xiaoban}
AAPT2="env QEMU_LD_PREFIX=/workspace/env/amd64root qemu-x86_64-static $BT/aapt2"

rm -rf "$OUT"
mkdir -p "$OUT/gen" "$OUT/classes" "$OUT/dex"

echo "[1/6] 编译资源"
$AAPT2 compile --dir "$P/res" -o "$OUT/res.zip"

echo "[2/6] 链接 + 生成 R.java"
$AAPT2 link -o "$OUT/base.apk" \
  -I "$AJ" \
  --manifest "$P/AndroidManifest.xml" \
  -R "$OUT/res.zip" \
  -A "$P/assets" \
  --java "$OUT/gen" \
  --auto-add-overlay

echo "[3/6] 编译 Java"
javac -nowarn -source 8 -target 8 -bootclasspath "$AJ" -d "$OUT/classes" \
  $(find "$P/src" "$OUT/gen" -name "*.java")

echo "[4/6] dex"
"$BT/d8" --lib "$AJ" --min-api 26 --output "$OUT/dex" \
  $(find "$OUT/classes" -name "*.class")

echo "[5/6] 打包"
cp "$OUT/base.apk" "$OUT/unsigned.apk"
(cd "$OUT/dex" && zip -q "$OUT/unsigned.apk" classes.dex)

echo "[6/6] 签名"
"$BT/apksigner" sign --ks "$KS" --ks-pass pass:$KS_PASS --key-pass pass:$KS_PASS \
  --out "$P/xiaoban-tools.apk" "$OUT/unsigned.apk"
"$BT/apksigner" verify --print-certs "$P/xiaoban-tools.apk" | head -2

ls -lh "$P/xiaoban-tools.apk"
echo "BUILD OK"
