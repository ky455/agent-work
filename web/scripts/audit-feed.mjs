#!/usr/bin/env node
/**
 * 只读自查：把 /api/feed 里的对账口径逐条复算，不一致就退出码 1。
 * 用法：
 *   node scripts/audit-feed.mjs                 # 现场构建一次（会访问 7 个来源）
 *   node scripts/audit-feed.mjs --snapshot      # 只读 snapshot/feed-snapshot.json，不联网
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const useSnapshot = process.argv.includes('--snapshot');
const srv = require(path.join(ROOT, 'server.js'));

const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok: !!ok, detail });
}

function sum(obj) {
  return Object.values(obj || {}).reduce((s, n) => s + n, 0);
}

async function loadPayload() {
  if (useSnapshot) {
    const file = path.join(ROOT, 'snapshot', 'feed-snapshot.json');
    if (!fs.existsSync(file)) throw new Error(`没有快照文件：${file}（先跑 npm run snapshot）`);
    const snap = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const [url, st] of Object.entries(snap.link_state || {})) {
      srv.linkState.set(url, { ...st, checked_at_ms: Date.parse(st.checked_at) || 0, from_snapshot: false, needs_reverify: false });
    }
    return {
      builtAtMs: snap.built_at_ms || Date.parse(snap.generated_at),
      items: snap.items,
      sources: snap.sources_list,
      mergeReport: snap.merge_report,
      audit: snap.audit || [],
      stale: !!snap.stale,
    };
  }
  return srv.buildFeed();
}

function main() {
  return loadPayload().then((built) => {
    const payload = srv.serialize(built, true);
    const { recon, stats, link_check: lc, merge_report: mr, items } = payload;

    // 1. 条数恒等式
    check('raw_total − merged = total', mr.raw_total - mr.merged.length === items.length, `${mr.raw_total} − ${mr.merged.length} = ${items.length}（identity: ${mr.identity}）`);
    // 2. 来源计数之和 = raw_total
    check('Σ by_source = raw_total', sum(Object.fromEntries(mr.by_source.map((s) => [s.key, s.count]))) === mr.raw_total, `${mr.by_source.map((s) => `${s.key}:${s.count}`).join(' ')}`);
    // 3. 人工条目数一致
    const manualCount = items.filter((i) => i.origin === 'manual').length;
    const curated = (mr.by_source.find((s) => s.key === 'curated') || {}).count;
    const manualMerged = mr.manual_merged || 0;
    check('by_source[curated] = origin=manual + 人工侧合并', curated === manualCount + manualMerged, `${curated} = ${manualCount} + ${manualMerged}`);
    // 4. 分类计数之和 = total
    check('Σ by_cat = total', sum(stats.by_cat) === items.length, JSON.stringify(stats.by_cat));
    // 5. 独立权益口径
    check('independent_benefits = total − group_dup', recon.independent_benefits === items.length - recon.group_dup, `${items.length} − ${recon.group_dup} = ${recon.independent_benefits}`);
    // 6. 三处 dead 同源
    check(
      'stats.dead_links = link_check.confirmed_dead = recon.link.dead',
      stats.dead_links === lc.confirmed_dead && lc.confirmed_dead === recon.link.dead,
      `${stats.dead_links} / ${lc.confirmed_dead} / ${recon.link.dead}`
    );
    // 7. dead 必须 GET 复核
    const badDead = (lc.dead || []).filter((d) => d.method !== 'GET');
    check('每条 dead 都有 GET 复核', badDead.length === 0, badDead.map((d) => d.url).join(', ') || '全部为 GET');
    // 8. 地区标签 ≤ 8
    const regionTags = (payload.tag_catalog.find((g) => g.group === '地区') || { tags: [] }).tags;
    check('地区标签 ≤ 8', regionTags.length <= 8, `${regionTags.length} 个：${regionTags.map((t) => t.label).join(' / ')}`);
    // 9. C 级证据不上架
    check('无 C 级证据在架', items.filter((i) => i.listed && i.evidence_strength === 'C').length === 0, `C 级 ${items.filter((i) => i.evidence_strength === 'C').length} 条（均未上架）`);
    // 10. merged 不能自己并到自己
    const selfMerge = mr.merged.filter((m) => m.kept_id && m.dropped_id === m.kept_id);
    check('merged[i].dropped_id ≠ kept_id', selfMerge.length === 0, selfMerge.map((m) => m.dropped_id).join(', ') || '0 条自并');
    // 11. 标签回扫
    check('标签回扫 0 处矛盾', payload.audit.issues.length === 0, JSON.stringify(payload.audit.issues.slice(0, 6)));
    if (payload.audit.warnings.length) check('分类提示（非阻塞）', true, `${payload.audit.warnings.length} 条待人工复核：${[...new Set(payload.audit.warnings.map((w) => w.kind))].join(' / ')}`);
    // 12. 入口类型合法性
    const badEntry = items.filter(
      (i) =>
        i.listed &&
        !['claim', 'apply', 'hub'].includes(i.entry_type) &&
        !(i.date_known && i.deadline_state !== 'expired')
    );
    check('上架入口仅 claim/apply/hub（或带截止日的通知页）', badEntry.length === 0, badEntry.map((i) => `${i.id}:${i.entry_type}`).join(', ') || 'ok');
    // 13. hub 同 host 只留 1 条
    const hubHosts = {};
    for (const i of items.filter((x) => x.listed && x.entry_type === 'hub')) {
      let h = '';
      try {
        h = new URL(i.url).host;
      } catch {
        h = i.url;
      }
      hubHosts[h] = (hubHosts[h] || 0) + 1;
    }
    const dupHub = Object.entries(hubHosts).filter(([, n]) => n > 1);
    check('hub 同 host 只留 1 条', dupHub.length === 0, dupHub.map(([h, n]) => `${h}×${n}`).join(', ') || 'ok');
    // 14. 无日期条目 date_known=false 且不进紧急
    const badDate = items.filter((i) => !i.deadline && i.deadline_state === 'urgent');
    check('无 deadline 不判紧急', badDate.length === 0, `${badDate.length} 条`);
    // 15. 时区未标不进紧急
    const tzUrgent = items.filter((i) => i.deadline_tz === 'unknown' && i.deadline_state === 'urgent');
    check('时区未标不进紧急', tzUrgent.length === 0, `${tzUrgent.length} 条`);
    // 16. 人工条目证据不是文件名
    const fileEvidence = items.filter((i) => i.evidence && /data\/.*\.json/.test(String(i.evidence.page_url)));
    check('取证不出现 data/*.json', fileEvidence.length === 0, `${fileEvidence.length} 条`);

    // 17. 资格未解析不变量（快照回落路径回归护栏）
    const badElig = items.filter((i) => String(i.eligibility_note || '').trim() && i.eligibility_state !== 'unparsed');
    const execUnparsed = items.filter((i) => i.eligibility_state === 'unparsed' && i.executable);
    check('备注非空 ⇒ 资格未解析', badElig.length === 0, `${badElig.length} 条矛盾`);
    check('资格未解析 ⇒ 不可照做', execUnparsed.length === 0, `${execUnparsed.length} 条`);
    // 18. 链接覆盖率口径：error 不计入已检测
    const lc2 = payload.link_check;
    check(
      '已检测 = 有结论数（不含探测失败）',
      lc2.checked === lc2.ok + lc2.blocked + lc2.confirmed_dead,
      `checked ${lc2.checked} vs ok ${lc2.ok}+blocked ${lc2.blocked}+dead ${lc2.confirmed_dead}`
    );
    check(
      '覆盖率 = 已检测 / 唯一链接',
      lc2.coverage_pct === Math.round((lc2.checked / lc2.unique_urls) * 100),
      `${lc2.coverage_pct}% = ${lc2.checked}/${lc2.unique_urls}（未判定 ${lc2.undetermined}）`
    );

    // 19. 二级分类必须覆盖全部条目，且 Σ子类 = 总数（15 值域）
    const SUBCATS15 = ['学习科研','求职实习','奖助资助','国际交流','创业开源','生活消费','出行住宿','健康医疗','金融保险','数码软件','文娱会员','校园服务','运营商','银行','云与算力'];
    const noSub = items.filter((i) => !i.subcat);
    const badSub = items.filter((i) => i.subcat && !SUBCATS15.includes(i.subcat));
    const subSum = Object.values(payload.stats.by_subcat).reduce((a, b) => a + b, 0);
    check('全部条目有二级分类', noSub.length === 0, noSub.map((i) => i.id).join(',') || 'ok');
    check('二级分类 ∈ 15 值域', badSub.length === 0, badSub.map((i) => `${i.id}:${i.subcat}`).join(',') || 'ok');
    check('Σby_subcat = 总数', subSum === items.length, `${subSum} vs ${items.length}`);
    check('子类数 ≤ 15', Object.keys(payload.stats.by_subcat).length <= 15, `${Object.keys(payload.stats.by_subcat).length} 个`);

    // 20. 页头「人工已核实 + 未取到原文 + 接口/页面解析」必须等于总数（第 2 轮验收 P2-3）
    const manualOk = items.filter((i) => i.origin === 'manual' && !/待核实/.test(i.status || '')).length;
    const manualPending = items.filter((i) => i.origin === 'manual' && /待核实/.test(i.status || '')).length;
    const machine = items.filter((i) => i.origin !== 'manual').length;
    check('页头三项相加 = 总数', manualOk + manualPending + machine === items.length, `${manualOk}+${manualPending}+${machine} vs ${items.length}`);

    // 21. 参赛主卡证据必须有非空可核查摘录（第 2 轮验收 P1-b）
    const trae = items.find((i) => i.id === 'trae-contest');
    check('参赛主卡有原文摘录', !!(trae && trae.evidence && (trae.evidence.excerpt || '').length > 60), trae ? `excerpt ${(trae.evidence.excerpt || '').length} 字 / ${trae.status}` : 'missing');

    // 26-28：核实四桶加总 / 合并拆分 / 覆盖率双口径
    const vb = recon.verify_buckets || {};
    const vbSum = (vb.manual_verified || 0) + (vb.manual_partial || 0) + (vb.manual_pending || 0) + (vb.machine || 0);
    check('核实四桶相加 = 总数', vbSum === items.length, `${vb.manual_verified}+${vb.manual_partial}+${vb.manual_pending}+${vb.machine} = ${vbSum}`);
    check('合并数拆分相加 = merged', (recon.merged_intrinsic || 0) + (recon.merged_cross || 0) === recon.merged, `${recon.merged_intrinsic} 固定 + ${recon.merged_cross} 随抓取 = ${recon.merged}`);
    const okPct = lc.unique_urls ? Math.round((lc.ok / lc.unique_urls) * 1000) / 10 : 0;
    check('ok_pct = 正常数/唯一链接', recon.link.ok_pct === okPct, `${recon.link.ok_pct}% vs ${okPct}%（正常 ${lc.ok}/${lc.unique_urls}）`);

    // 29-32：分步教程（第 3 批 howto-steps：114 条改写 + 2 条不拆）
    const hs = recon.howto_steps || {};
    const stepItems = items.filter((i) => Array.isArray(i.howto_steps) && i.howto_steps.length);
    const stepsTotal = stepItems.reduce((s, i) => s + i.howto_steps.length, 0);
    check('分步教程条数/步数 = recon 记录', hs.items_with_steps === stepItems.length && hs.steps_total === stepsTotal, `${stepItems.length} 条 / ${stepsTotal} 步（recon ${hs.items_with_steps}/${hs.steps_total}）`);
    const badSeq = stepItems.filter((i) => i.howto_steps.some((s, k) => s.step !== k + 1 || !String(s.text || '').trim()));
    check('分步序号连续且正文非空', badSeq.length === 0, badSeq.map((i) => i.id).join(',') || 'ok');
    const badStage = stepItems.filter((i) => i.howto_steps.some((s) => !['去哪', '准备什么', '点什么', '注意什么'].includes(s.stage)));
    check('分步环节 ∈ 去哪/准备什么/点什么/注意什么', badStage.length === 0, badStage.map((i) => i.id).join(',') || 'ok');
    const notSplit = items.filter((i) => i.howto_steps_status === 'not_splittable');
    check('「原文未给步骤」不编造步骤', notSplit.every((i) => !i.howto_steps) && notSplit.every((i) => String(i.howto || '').trim()), `${notSplit.length} 条：${notSplit.map((i) => i.id).join(',') || '—'}`);
    check('分步教程覆盖 ≥ 114 条', stepItems.length >= 114, `${stepItems.length} 条`);

    const failed = checks.filter((c) => !c.ok);
    console.log('\n===== 对账自查 =====');
    for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}  —— ${c.detail}`);
    console.log(`\n总计 ${checks.length} 项，通过 ${checks.length - failed.length}，失败 ${failed.length}`);
    console.log(
      `\n口径：${items.length} 条 / 独立权益 ${recon.independent_benefits} 项 / 可上架 ${recon.listed}（入口待补 ${recon.hidden_entry}）· 字段完整 ${recon.field_complete} · 可照做 ${recon.executable} · 资格已解析 ${recon.eligibility_parsed} · 7 天内 ${recon.urgent} · 已过期 ${recon.expired} · 时区未标 ${recon.tz_unknown} · 链接失效 ${recon.link.dead}（复核中 ${recon.link.dead_pending}，覆盖 ${recon.link.checked}/${recon.link.unique}）`
    );
    console.log(`分类：${JSON.stringify(stats.by_cat)}  二级：${JSON.stringify(stats.by_subcat)}  入口：${JSON.stringify(stats.by_entry_type)}`);
    if (failed.length) process.exitCode = 1;
  });
}

main().catch((err) => {
  console.error('[audit] 失败', err);
  process.exit(1);
});
