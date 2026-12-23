#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
for file in assets/js/*.js test/*.cjs; do node --check "$file"; done
classes=$(mktemp -d)
trap 'rm -rf -- "$classes"' EXIT
for file in test/*-test.js; do node "$file" | tee -a "$classes/modules.log"; done
awk '/^  (✓|ok )/ {n++} END {print "模块检查通过",n+0}' "$classes/modules.log"
node test/integration.cjs .
compiler=(javac)
if ! command -v javac >/dev/null; then compiler=(java -m jdk.compiler/com.sun.tools.javac.Main); fi
"${compiler[@]}" -encoding UTF-8 -d "$classes" src/com/xiaoban/tools/{DeviceGate,GuardPolicy,CommandScheduler,ReconnectPolicy}.java test/java/{RuntimeTest,SchedulerTest}.java
java -cp "$classes" com.xiaoban.tools.RuntimeTest
java -cp "$classes" com.xiaoban.tools.SchedulerTest
"${compiler[@]}" -encoding UTF-8 -d "$classes" src/com/xiaoban/tools/{TimeEvent,TimeSessions}.java test/java/TimeTest.java
java -cp "$classes" com.xiaoban.tools.TimeTest
