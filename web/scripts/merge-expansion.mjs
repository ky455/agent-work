#!/usr/bin/env node
/**
 * 接入外部扩源产物（需求盘点侧交付，第 5 轮格式）
 *
 *   <dir>/items.json           { new_items: [...], patches: [...] }
 *   <dir>/evidence-fixes.json  { items: [{ id, claim_url, source_now, evidence, verify_level, action, ... }] }
 *
 * 用法：
 *   node scripts/merge-expansion.mjs                    # 合并（默认目录 /home/trae/campus-radar/expansion）
 *   node scripts/merge-expansion.mjs --dir <path>
 *   node scripts/merge-expansion.mjs --check            # 只校验，不写文件
 *   node scripts/merge-expansion.mjs --report <path>    # 另存合并报告 JSON
 *
 * 字段适配（外部 schema → 本项目 schema，均为可逆映射，不改写内容）：
 *   use_case → usage          how_to_claim → howto        verify_level → status（A/B/C 映射成中文状态）
 *   claim_url → url（仅 http(s)，且 patches 里的 url 优先级更高）   source_now → source
 *   evidence{fetch_method,checked_at} → evidence{fetch_method,verified_at}
 *   tags（外部预生成）丢弃，由 server.js deriveTags 统一重算，避免两套标签词表
 *   subcat 采信（必须落在 7 值域内）；region/school/hub_url/related_ids 保留
 *   you_pay / claim_steps / docs_needed / claim_channel / cond_why / alt_urls 属外部附加字段，不参与渲染，原样留存
 *   shelf=下架 → 由 server.js 在加载期排除（数据保留可审计，不上架、不计入总数）
 *
 * 校验（不满足整条拒收并写原因）：id/name/cat/url/source/conditions 必填；url/source 必须 http(s)；
 * cat 只能是 比赛/学生福利/AI额度/校园活动；entry_type 若给出必须合法；已存在 id 或同名同链接跳过。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const dirArg = args.indexOf('--dir');
const DIR = dirArg >= 0 ? args[dirArg + 1] : '/home/trae/campus-radar/expansion';
const reportArg = args.indexOf('--report');
const REPORT = reportArg >= 0 ? args[reportArg + 1] : '';
const CHECK_ONLY = args.includes('--check');

const CATS = ['比赛', '学生福利', 'AI额度', '校园活动'];
const ENTRY_TYPES = ['claim', 'apply', 'notice', 'hub', 'faq', 'news'];
const SUBCATS = ['运营商', '银行', '云与算力', '教育价', '会员影音', '出行票务', '学习资源'];
const REQUIRED = ['id', 'name', 'cat', 'url', 'source', 'conditions'];

/** 同一权益但换了个 id/链接：新条目并入已有条目，并把新证据补到已有条目上 */
const SAME_AS_EXISTING = {
  'cf-workers-ai-free': 'cloudflare-workers-ai',
};

/** 增量数据没有 entry_type：校园活动按入口性质显式指定（其余类别走默认：比赛 apply / 福利与额度 claim） */
const ENTRY_OVERRIDES = {
  'gh-campus-experts': 'apply',
  'iflytek-campus-ambassador': 'apply',
  'mlsa-microsoft': 'apply',
  'gdsc-lead': 'apply',
  'zyz-beijing': 'apply',
  '5idream-daomeng': 'apply',
  chinavolunteer: 'hub',
};

const VERIFY_STATUS = {
  A: '已核实',
  B: '待核实（来源页可达，原文未取到）',
  C: '待核实（来源页不可用）',
};

function readJson(f) {
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}
function arrOf(j) {
  return Array.isArray(j) ? j : Array.isArray(j.items) ? j.items : [];
}
function isHttp(u) {
  return /^https?:\/\//i.test(String(u || ''));
}
function normUrl(u) {
  return String(u || '')
    .trim()
    .replace(/^http:\/\//i, 'https://')
    .replace(/\/+$/, '')
    .toLowerCase();
}
function normName(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s·・（）()【】\[\]、，,。.:：/|-]+/g, '');
}
function dataDir() {
  const dirs = [path.join(ROOT, 'data'), path.join(ROOT, '..', 'data')];
  const d = dirs.find((x) => fs.existsSync(x));
  if (!d) throw new Error('未找到 data/ 目录');
  return d;
}
function dataFiles(dir) {
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'card-details.json' && f !== 'curated-expansion.json');
}
function readAll(dir, files) {
  const out = [];
  for (const f of files) {
    try {
      for (const it of arrOf(readJson(path.join(dir, f)))) if (it && it.id) out.push({ it, file: f });
    } catch (err) {
      console.log(`[merge] 跳过无法解析的 ${f}：${err.message}`);
    }
  }
  return out;
}
function writeData(dir, file, json) {
  fs.writeFileSync(path.join(dir, file), `${JSON.stringify(json, null, 1)}\n`);
}

/** 外部条目 → 本项目条目（只映射字段，不改内容） */
function adaptNew(it) {
  const out = {
    id: it.id,
    name: it.name,
    vendor: it.vendor || '',
    cat: it.cat,
    value: it.value || '',
    gain: it.gain || it.value || '',
    usage: it.usage || it.use_case || '',
    howto: it.howto || it.how_to_claim || '',
    expires: it.expires || '',
    deadline: it.deadline || null,
    deadline_note: it.deadline_note || (it.deadline ? '' : '官网未写明截止日期'),
    conditions: it.conditions || '',
    applicability: it.applicability || '',
    url: it.url,
    source: it.source || it.url,
    status: it.status || VERIFY_STATUS[it.verify_level] || '待核实',
    verified_at: it.verified_at || (it.evidence && it.evidence.checked_at) || '',
    risk: it.risk || '',
    notes: it.notes || '',
    need_email: it.need_email === undefined ? null : it.need_email,
    need_card: it.need_card === undefined ? null : it.need_card,
    need_student: it.need_student === undefined ? null : it.need_student,
    undergrad_only: it.undergrad_only === undefined ? null : it.undergrad_only,
    entry_type: it.entry_type || ENTRY_OVERRIDES[it.id] || undefined,
    deadline_tz: it.deadline_tz || undefined,
    grad_after: it.grad_after || null,
    hub_url: it.hub_url === true || undefined,
    // 交付里新条目的 related_ids 只是「可相互参考」，指向的 dxs 总入口本身仍是独立条目；
    // 直接沿用会在 UI 上伪造成「已并入」，真正合并只由 server 的 hub 同 host 规则产生
    related_ids: undefined,
    region: it.region || undefined,
    school: it.school || null,
    shelf: it.shelf || undefined,
    shelf_why: it.shelf_why || undefined,
  };
  if (it.subcat && SUBCATS.includes(it.subcat)) out.subcat = it.subcat;
  if (it.cond && typeof it.cond === 'object') out.cond = it.cond;
  if (it.evidence && it.evidence.page_url) {
    out.evidence = {
      page_url: it.evidence.page_url,
      http_status: Number(it.evidence.http_status) || 0,
      bytes: Number(it.evidence.bytes) || 0,
      excerpt: it.evidence.excerpt || '',
      fetch_method: it.evidence.fetch_method || '',
      checked_at: it.evidence.checked_at || it.verified_at || '',
    };
  }
  // 外部附加字段：原样留存，不参与渲染
  for (const k of ['you_pay', 'claim_steps', 'docs_needed', 'claim_channel', 'cond_why', 'alt_urls', 'verify_level']) {
    if (it[k] !== undefined) out[k] = it[k];
  }
  // 丢弃：外部预生成 tags（统一由 server.js 重算）
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
}

function main() {
  const itemsFile = path.join(DIR, 'items.json');
  const fixesFile = path.join(DIR, 'evidence-fixes.json');
  const hasItems = fs.existsSync(itemsFile);
  const hasFixes = fs.existsSync(fixesFile);
  console.log(`[merge] 扩源目录：${DIR}`);
  if (!hasItems && !hasFixes) {
    console.log('[merge] 目录里没有 items.json / evidence-fixes.json —— 本次不合并，退出码 0。');
    return;
  }

  const dir = dataDir();
  const files = dataFiles(dir);
  const existing = readAll(dir, files);
  const byId = new Map(existing.map((r) => [r.it.id, r]));
  const byNameUrl = new Map(existing.map((r) => [`${normName(r.it.name)}|${normUrl(r.it.url)}`, r]));

  const report = {
    dir,
    generated_at: new Date().toISOString(),
    new_accepted: 0,
    new_rejected: 0,
    rejected: [],
    duplicates_merged: [],
    patches_applied: 0,
    patches_skipped: [],
    evidence_applied: 0,
    evidence_missing: [],
    shelf_changes: [],
    adaptations: [],
  };

  /* ---------------- 1. evidence-fixes：证据补真（先做，patches 可覆盖 url） ---------------- */
  if (hasFixes) {
    const fixes = arrOf(readJson(fixesFile));
    console.log(`[merge] evidence-fixes.json：${fixes.length} 条`);
    const touched = new Set();
    for (const fx of fixes) {
      if (!fx || !fx.id) continue;
      const rec = byId.get(fx.id);
      if (!rec) {
        report.evidence_missing.push({ id: fx.id, reason: 'data/ 里没有这个 id' });
        continue;
      }
      const it = rec.it;
      if (isHttp(fx.claim_url) && fx.claim_url !== it.url && !it.url_patched) it.url = fx.claim_url;
      if (isHttp(fx.source_now)) it.source = fx.source_now;
      if (fx.evidence && fx.evidence.page_url) {
        it.evidence = {
          page_url: fx.evidence.page_url,
          http_status: Number(fx.evidence.http_status) || 0,
          bytes: Number(fx.evidence.bytes) || 0,
          excerpt: fx.evidence.excerpt || '',
          fetch_method: fx.evidence.fetch_method || '',
          checked_at: fx.evidence.checked_at || fx.verified_at || '',
        };
      }
      if (fx.verify_level && VERIFY_STATUS[fx.verify_level]) it.status = VERIFY_STATUS[fx.verify_level];
      if (fx.verify_level) it.verify_level = fx.verify_level;
      if (fx.evidence && fx.evidence.checked_at) it.verified_at = fx.evidence.checked_at;
      if (fx.action === '下架') {
        it.shelf = '下架';
        it.shelf_why = fx.action_note || fx.why || '需求侧判定下架';
        report.shelf_changes.push({ id: it.id, shelf: '下架', why: it.shelf_why });
      } else if (fx.action === '并入 hub') {
        it.shelf = '并入 hub';
        it.shelf_why = fx.action_note || fx.why || '';
      } else if (fx.action && /^过期/.test(fx.action)) {
        it.shelf_state = '过期（保留 API，默认隐藏）';
      }
      touched.add(rec.file);
      report.evidence_applied += 1;
    }
    report.adaptations.push('evidence-fixes：claim_url→url、source_now→source、evidence.fetch_method/checked_at→evidence.fetch_method/verified_at、verify_level→status（A 已核实 / B/C 待核实并注明原因）');
    for (const f of touched) {
      const json = readJson(path.join(dir, f));
      const arr = Array.isArray(json) ? json : json.items;
      for (const it of arr) {
        const hit = byId.get(it.id);
        if (hit && hit.file === f) Object.assign(it, hit.it);
      }
      if (!CHECK_ONLY) writeData(dir, f, json);
    }
    console.log(`[merge] 证据写入 ${report.evidence_applied} 条，涉及 ${touched.size} 个数据文件`);
  }

  /* ---------------- 2. items.json patches：字段修订（url 优先于 evidence 的 claim_url） ---------------- */
  if (hasItems) {
    const payload = readJson(itemsFile);
    const patches = payload.patches || [];
    console.log(`[merge] items.json：new_items ${(payload.new_items || []).length} 条 / patches ${patches.length} 条`);
    const touched = new Set();
    for (const p of patches) {
      const rec = byId.get(p.id);
      if (!rec) {
        report.patches_skipped.push({ id: p.id, reason: 'data/ 里没有这个 id' });
        continue;
      }
      const set = p.set || {};
      for (const [k, v] of Object.entries(set)) {
        if (k === 'shelf') {
          rec.it.shelf = v;
          rec.it.shelf_why = p.why || '';
          report.shelf_changes.push({ id: p.id, shelf: v, why: p.why || '' });
          continue;
        }
        if (k === 'hub_url') {
          rec.it.hub_url = true;
          rec.it.hub_note = v;
          continue;
        }
        rec.it[k] = v;
      }
      touched.add(rec.file);
      report.patches_applied += 1;
    }
    for (const f of touched) {
      const json = readJson(path.join(dir, f));
      const arr = Array.isArray(json) ? json : json.items;
      for (const it of arr) {
        const hit = byId.get(it.id);
        if (hit && hit.file === f) Object.assign(it, hit.it);
      }
      if (!CHECK_ONLY) writeData(dir, f, json);
    }
    console.log(`[merge] 修订应用 ${report.patches_applied} 条`);

    /* ---------------- 3. new_items：校验 + 适配 + 去重 ---------------- */
    const incoming = payload.new_items || [];
    const accepted = [];
    for (const it of incoming) {
      const missing = REQUIRED.filter((k) => !it || it[k] === undefined || it[k] === null || it[k] === '');
      if (missing.length) {
        report.new_rejected += 1;
        report.rejected.push({ id: it && it.id, reason: `缺字段 ${missing.join('/')}` });
        continue;
      }
      if (!isHttp(it.url) || !isHttp(it.source)) {
        report.new_rejected += 1;
        report.rejected.push({ id: it.id, reason: 'url/source 不是官方 http(s) 链接' });
        continue;
      }
      if (!CATS.includes(it.cat)) {
        report.new_rejected += 1;
        report.rejected.push({ id: it.id, reason: `cat 不在 ${CATS.join('/')} 内：${it.cat}` });
        continue;
      }
      if (it.entry_type && !ENTRY_TYPES.includes(it.entry_type)) {
        report.new_rejected += 1;
        report.rejected.push({ id: it.id, reason: `entry_type 非法：${it.entry_type}` });
        continue;
      }
      const alias = SAME_AS_EXISTING[it.id];
      if (alias && byId.has(alias)) {
        // 同一权益换 id：把新证据/额度文案补到已有条目，不新增条数
        const target = byId.get(alias).it;
        target.value = it.value || target.value;
        target.gain = it.gain || it.use_case || target.gain;
        target.usage = it.use_case || target.usage;
        target.howto = it.how_to_claim || target.howto;
        target.conditions = it.conditions || target.conditions;
        if (it.evidence && it.evidence.page_url) {
          target.evidence = {
            page_url: it.evidence.page_url,
            http_status: Number(it.evidence.http_status) || 0,
            bytes: Number(it.evidence.bytes) || 0,
            excerpt: it.evidence.excerpt || '',
            fetch_method: it.evidence.fetch_method || '',
            checked_at: it.evidence.checked_at || '',
          };
          target.source = isHttp(it.source) ? it.source : target.source;
        }
        if (it.verify_level && VERIFY_STATUS[it.verify_level]) target.status = VERIFY_STATUS[it.verify_level];
        target.verified_at = it.verified_at || target.verified_at;
        report.duplicates_merged.push({ new_id: it.id, merged_into: alias, reason: '同一权益（不同 id/链接），只保留已有条目并补新证据' });
        continue;
      }
      const key = `${normName(it.name)}|${normUrl(it.url)}`;
      if (byId.has(it.id) || byNameUrl.has(key)) {
        report.new_rejected += 1;
        report.rejected.push({ id: it.id, reason: 'id 或同名同链接已存在，跳过（不覆盖已核实版）' });
        continue;
      }
      const adapted = adaptNew(it);
      byId.set(adapted.id, { it: adapted, file: 'curated-expansion.json' });
      byNameUrl.set(key, { it: adapted, file: 'curated-expansion.json' });
      accepted.push(adapted);
    }
    report.new_accepted = accepted.length;
    if (!CHECK_ONLY) {
      // 幂等：重建 curated-expansion.json，只放本轮通过校验的新增条目
      writeData(dir, 'curated-expansion.json', accepted);
      console.log(`[merge] 已写入 data/curated-expansion.json：${accepted.length} 条`);
    }
    report.adaptations.push('new_items：related_ids 丢弃（交付里的交叉引用不是合并事实，合并只由 hub 同 host 规则产生）；use_case→usage、how_to_claim→howto、verify_level→status、evidence.fetch_method/checked_at→evidence.fetch_method/verified_at、丢弃外部预生成 tags（由 server 重算）、subcat 采信（限 7 值域）、校园活动按入口性质补 entry_type');
  }

  console.log('\n===== 合并结果 =====');
  console.log(`新增接收 ${report.new_accepted} 条，拒收 ${report.new_rejected} 条，同权益并入 ${report.duplicates_merged.length} 条`);
  console.log(`修订应用 ${report.patches_applied} 条，证据写入 ${report.evidence_applied} 条`);
  if (report.rejected.length) {
    console.log('拒收明细：');
    for (const r of report.rejected) console.log(`  - ${r.id}：${r.reason}`);
  }
  if (report.evidence_missing.length) {
    console.log('证据未命中：');
    for (const r of report.evidence_missing.slice(0, 10)) console.log(`  - ${r.id}：${r.reason}`);
  }
  if (report.shelf_changes.length) console.log(`下架/并入标记 ${report.shelf_changes.length} 条`);

  if (REPORT && !CHECK_ONLY) {
    fs.mkdirSync(path.dirname(REPORT), { recursive: true });
    fs.writeFileSync(REPORT, `${JSON.stringify(report, null, 1)}\n`);
    console.log(`[merge] 合并报告：${REPORT}`);
  }
  if (CHECK_ONLY) console.log('[merge] --check 模式：未写任何文件');
}

main();
