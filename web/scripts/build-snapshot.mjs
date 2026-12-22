#!/usr/bin/env node
/**
 * 生成打包快照 web/snapshot/feed-snapshot.json
 *
 * 用途：冷实例启动时先出内容（跨实例、跨重启唯一有效的载体），
 * 同时作为单源抓取失败时的兜底（进程内 last_good 失效后的第二层）。
 *
 * 规则：
 *  - 只存原始观测（state / http_status / method / checked_at），不存「现在是否失效」的判断；
 *  - 条目数为 0 或明显过少时构建失败（不允许静默发布空快照）；
 *  - 链接探测有时间预算，超时未探完的就不写，页面会显示「未检测」而不是「失效 0 条」。
 *
 * 用法：node scripts/build-snapshot.mjs [--no-probe]
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'snapshot');
const OUT_FILE = path.join(OUT_DIR, 'feed-snapshot.json');

const args = process.argv.slice(2);
const NO_PROBE = args.includes('--no-probe');
const PROBE_BUDGET_MS = Number(process.env.SNAPSHOT_PROBE_BUDGET_MS || 120000);
const MIN_ITEMS = Number(process.env.SNAPSHOT_MIN_ITEMS || 50);

const srv = require(path.join(ROOT, 'server.js'));

function iso(ms) {
  return new Date(ms).toISOString();
}

async function probeAll(urls) {
  const state = new Map();
  const started = Date.now();
  let cursor = 0;
  let done = 0;
  async function worker() {
    while (cursor < urls.length && Date.now() - started < PROBE_BUDGET_MS) {
      const url = urls[cursor];
      cursor += 1;
      try {
        const r = await srv.probeLink(url);
        state.set(url, { ...r, checked_at: iso(Date.now()) });
      } catch (err) {
        state.set(url, { state: 'error', http_status: 0, method: 'GET', head_status: 0, error: String(err.message || err), checked_at: iso(Date.now()) });
      }
      done += 1;
      if (done % 20 === 0) console.log(`[snapshot] 链接探测 ${done}/${urls.length}`);
    }
  }
  await Promise.all(Array.from({ length: Math.min(10, urls.length) }, worker));
  return { state, done, elapsed: Date.now() - started, timedOut: done < urls.length };
}

async function main() {
  console.log('[snapshot] 开始构建快照…');
  const built = await srv.buildFeed();

  if (!built || !Array.isArray(built.items) || built.items.length < MIN_ITEMS) {
    console.error(`[snapshot] 失败：条目数 ${built && built.items ? built.items.length : 0} < ${MIN_ITEMS}，拒绝写空/半快照`);
    process.exit(1);
  }

  const urls = [...new Set(built.items.map((i) => i.url).filter(Boolean))];
  let linkState = {};
  let probeMeta = { done: 0, elapsed: 0, timedOut: false, skipped: true };
  if (!NO_PROBE) {
    console.log(`[snapshot] 探测 ${urls.length} 个唯一链接（预算 ${PROBE_BUDGET_MS}ms）…`);
    const r = await probeAll(urls);
    linkState = Object.fromEntries(r.state);
    probeMeta = { done: r.done, elapsed: r.elapsed, timedOut: r.timedOut, skipped: false };
  }

  // 用同一份 linkState 生成 summary，snapshot 里留下当时的覆盖率
  for (const [url, st] of Object.entries(linkState)) {
    srv.linkState.set(url, { ...st, checked_at_ms: Date.parse(st.checked_at) || Date.now(), from_snapshot: false, needs_reverify: false });
  }
  const summary = srv.linkSummary(built.items);

  const sourcesMap = {};
  for (const s of built.sources) {
    const items = built.items.filter((it) => it.source_key === s.key && it.origin !== 'manual');
    sourcesMap[s.key] = { status: s.status, count: items.length, fetched_at: s.fetched_at || iso(built.builtAtMs), note: s.note || '', items };
  }

  const payload = {
    schema: 2,
    generated_at: iso(built.builtAtMs),
    built_at_ms: built.builtAtMs,
    identity: built.mergeReport.identity,
    items: built.items,
    sources: sourcesMap,
    sources_list: built.sources,
    merge_report: built.mergeReport,
    audit: built.audit,
    stale: built.stale,
    link_state: linkState,
    link_summary: summary,
    probe: probeMeta,
  };

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(OUT_FILE, `${JSON.stringify(payload)}\n`);
  const bytes = fs.statSync(OUT_FILE).size;
  console.log(
    `[snapshot] 已写入 ${path.relative(ROOT, OUT_FILE)}：${built.items.length} 条 · ${bytes} 字节 · 链接已探 ${summary.checked}/${summary.unique}（确认失效 ${summary.dead_confirmed}，复核中 ${summary.dead_pending}）`
  );
  if (probeMeta.timedOut) console.log('[snapshot] 提示：链接探测超预算，剩余链接留空，页面会显示「未检测」');
}

main().catch((err) => {
  console.error('[snapshot] 异常', err);
  process.exit(1);
});
