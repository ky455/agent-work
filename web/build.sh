#!/bin/sh
set -eu

# 无第三方依赖：构建只做文件搬运，把运行期需要的文件全部放进 dist/
mkdir -p dist
cp server.js run.sh dist/
cp -R public dist/public
if [ -d data ]; then
  cp -R data dist/data
fi
chmod 755 dist/run.sh

# 启动期必需文件缺失就让构建失败，而不是等运行时报错
test -f dist/server.js
test -f dist/run.sh
test -f dist/public/index.html
test -f dist/public/app.js
test -f dist/public/styles.css
test -f dist/data/curated-42.json
