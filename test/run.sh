#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
for file in assets/js/*.js test/*.cjs; do node --check "$file"; done
for file in test/*-test.js; do node "$file"; done
node test/integration.cjs .
classes=$(mktemp -d)
trap 'rm -rf -- "$classes"' EXIT
compiler=(javac)
if ! command -v javac >/dev/null; then compiler=(java -m jdk.compiler/com.sun.tools.javac.Main); fi
"${compiler[@]}" -encoding UTF-8 -d "$classes" src/com/xiaoban/tools/{DeviceGate,GuardPolicy}.java test/java/RuntimeTest.java
java -cp "$classes" com.xiaoban.tools.RuntimeTest
"${compiler[@]}" -encoding UTF-8 -d "$classes" src/com/xiaoban/tools/{TimeEvent,TimeSessions}.java test/java/TimeTest.java
java -cp "$classes" com.xiaoban.tools.TimeTest
