#!/usr/bin/env bash
set -euo pipefail
: "${ANDROID_ALL_JAR:?请设置 android-all-14-robolectric-10818077.jar 路径}"
jar=$(realpath "$ANDROID_ALL_JAR")
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
mkdir -p "$tmp/classes" "$tmp/files"
compiler=(javac)
if ! command -v javac >/dev/null; then compiler=(java -m jdk.compiler/com.sun.tools.javac.Main); fi
"${compiler[@]}" -encoding UTF-8 -proc:none -d "$tmp/classes" -cp "$jar" \
  src/com/xiaoban/tools/{SceneFile,LocalHttp,CommandScheduler,DeviceGate,ReconnectPolicy,TermuxReconnect}.java test/android/{FileUtils,SceneFileTest,LocalHttpTest,WakeIntentTest}.java
java -cp "$tmp/classes:$jar" com.xiaoban.tools.SceneFileTest "$tmp/files"
java -cp "$tmp/classes:$jar" com.xiaoban.tools.LocalHttpTest
java -cp "$tmp/classes:$jar" com.xiaoban.tools.WakeIntentTest
