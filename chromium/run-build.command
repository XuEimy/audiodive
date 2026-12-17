#!/bin/bash
# Build and package AudioDive.app in a Terminal window.
# Started from Terminal, the build runs at normal priority on all cores.
# Processes started over a remote session are throttled to the efficiency
# cores (priority 4), about three times slower.
# Closing this window stops the build; running it again resumes where it left off.
cd "$(dirname "$0")"
printf '\033]0;AudioDive 编译中（不要关闭）\007'
echo "AudioDive: 正在编译自研内核，编完会自动打包到桌面「AudioDive 产物/应用」。"
echo "关掉这个窗口会中止编译；重新双击 chromium/run-build.command 可从断点继续。"
echo
./chain.sh
echo
tail -3 build.log
tail -3 package.log 2>/dev/null
echo "结束。"
