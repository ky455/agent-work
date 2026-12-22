#!/bin/sh
set -eu

# 无第三方依赖：构建只做文件搬运 + 生成打包快照，把运行期需要的文件全部放进 dist/
rm -rf dist
mkdir -p dist
cp server.js run.sh dist/
cp -R public dist/public

# 数据：优先 web/data，其次仓库根 data/（构建产物必须自带 data，避免部署后找不到）
if [ -d data ]; then
  cp -R data dist/data
elif [ -d ../data ]; then
  cp -R ../data dist/data
fi

# 打包快照：跨实例/跨重启唯一有效的兜底；生成失败就让构建失败，不静默发布空快照
node scripts/build-snapshot.mjs
cp -R snapshot dist/snapshot

chmod 755 dist/run.sh

# 启动期必需文件缺失就让构建失败，而不是等运行时报错
test -f dist/server.js
test -f dist/run.sh
test -f dist/public/index.html
test -f dist/public/app.js
test -f dist/public/styles.css
test -f dist/data/curated-42.json
test -f dist/snapshot/feed-snapshot.json

echo "[build] dist/ 就绪"
