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
const dir2Arg = args.indexOf('--dir2');
// 第二批（全场景扩源）：目录下每个 *.json 都当作条目数组读取
const DIR2 = dir2Arg >= 0 ? args[dir2Arg + 1] : '/home/trae/campus-radar/expansion2';
const dir3Arg = args.indexOf('--dir3');
// 第三批（薄弱场景补条 + 分步教程）：thin.json 走新增池，howto-steps.json 只做字段补丁
const DIR3 = dir3Arg >= 0 ? args[dir3Arg + 1] : '/home/trae/campus-radar/expansion3';
const CHECK_ONLY = args.includes('--check');

const CATS = ['比赛', '学生福利', 'AI额度', '校园活动', '新人福利'];
const ENTRY_TYPES = ['claim', 'apply', 'notice', 'hub', 'faq', 'news'];
const SUBCATS = ['学习科研','求职实习','奖助资助','国际交流','创业开源','生活消费','出行住宿','健康医疗','金融保险','数码软件','文娱会员','校园服务','运营商','银行','云与算力'];
const SUBCAT_ALIAS = { 学习资源: '学习科研', 会员影音: '文娱会员', 教育价: '数码软件', 出行票务: '出行住宿', 比赛: '学习科研', 科研开放日: '学习科研', 科研训练营: '学习科研', 科研研学: '学习科研' };
const REQUIRED = ['id', 'name', 'cat', 'url', 'source', 'conditions'];

/** 同一权益但换了个 id/链接：新条目并入已有条目，并把新证据补到已有条目上 */
const SAME_AS_EXISTING = {
  'cf-workers-ai-free': 'cloudflare-workers-ai',
};

/** 名称相似度（字符二元组 Dice）：同链接不代表同一权益，必须名字也接近才算重复 */
function nameSim(a, b) {
  const bi = (s) => {
    const t = normName(s);
    const set = new Set();
    for (let i = 0; i < t.length - 1; i += 1) set.add(t.slice(i, i + 2));
    return set;
  };
  const A = bi(a);
  const B = bi(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter += 1;
  return (2 * inter) / (A.size + B.size);
}

/** 跨批同一权益但命名差异大（名称相似度不到阈值）：显式并到先出现的一条 */
const CROSS_BATCH_ALIAS = {
  'fin-cdb-syd-loan': 'cdb-syd-student-loan',
  'campus-ncss': 'ncss-24365',
};

/** 条目完整度打分：等级 A>B>C，再看字段数与是否有原文摘录 */
function richness(it) {
  const lv = { A: 3, B: 2, C: 1 }[it.verify_level] || 0;
  const fields = ['value', 'gain', 'usage', 'use_case', 'howto', 'how_to_claim', 'conditions', 'applicability', 'deadline', 'risk', 'notes', 'claim_steps', 'docs_needed', 'claim_channel', 'cond', 'region', 'you_pay'].filter(
    (k) => it[k] !== undefined && it[k] !== null && it[k] !== ''
  ).length;
  const ex = it.evidence && it.evidence.excerpt ? 2 : 0;
  return lv * 100 + fields + ex;
}

/** 把 loser 里 winner 缺的字段补过去（不覆盖已有值），证据只在 winner 没有时补 */
function absorb(winner, loser) {
  for (const [k, v] of Object.entries(loser)) {
    if (v === undefined || v === null || v === '') continue;
    // 生命周期字段不参与合并：旧条被替换/下架的状态不能传染给新条（否则重跑一次就把新条也下架）
    if (k === 'id' || k === 'evidence' || k === 'shelf' || k === 'shelf_why' || k === 'shelf_state') continue;
    if (winner[k] === undefined || winner[k] === null || winner[k] === '') winner[k] = v;
  }
  if ((!winner.evidence || !winner.evidence.excerpt) && loser.evidence && loser.evidence.page_url) winner.evidence = loser.evidence;
}

/** 本地修订：交付侧仍按「学生福利」归类，但原文自证不限学生；重建 curated-expansion 时保留这些修订 */
const LOCAL_OVERRIDES = {
  'aws-educate-free': {
    cat: '新人福利',
    evidence: {
      page_url: 'https://aws.amazon.com/education/awseducate/',
      http_status: 200,
      bytes: 388370,
      excerpt: 'Build your cloud skills at your own pace, on your own time, and completely for free',
      fetch_method: 'GET',
      excerpt_lang: 'en',
      checked_at: '2026-12-22',
    },
    status: '已核实',
    verify_level: 'A',
  },
  'vercel-hobby-free': { cat: '新人福利' },
  'supabase-free': { cat: '新人福利' },
  'huawei-edu-cert-exchange': { cat: '新人福利' },
};

/** 替换：新条目取代旧的空壳条目（旧条保留在数据里可审计，但标下架、不计入总数） */
const REPLACEMENTS = {
  'thin3-rail-student-verify': 'railway-student-ticket',
};
const REPLACE_WHY = {
  'railway-student-ticket': '原条来源只有 12306 首页、无原文摘录（空壳），改用 12306 购票须知规程原文',
};

/** 同一权益但换了 id：并入已有条目（不新增条数） */
const ENTRY_OVERRIDES = {
  'gh-campus-experts': 'apply',
  'iflytek-campus-ambassador': 'apply',
  'mlsa-microsoft': 'apply',
  'gdsc-lead': 'apply',
  'zyz-beijing': 'apply',
  '5idream-daomeng': 'apply',
  chinavolunteer: 'hub',
  // 第 3 批：领取通道原文自证「线下/自动」，页面本身没有可点的报名入口 → 标 notice（入口待补），不冒充「去领取」
  'thin3-hunan-campus-canteen': 'notice',
  'thin3-jxust-canteen': 'notice',
  'thin3-normal-student-waiver': 'notice',
  'thin3-teacher-medical-check': 'notice',
  'thin3-critical-illness-insurance': 'notice',
  'thin3-internship-liability': 'notice',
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
  const sub = SUBCAT_ALIAS[it.subcat] || it.subcat;
  if (sub && SUBCATS.includes(sub)) out.subcat = sub;
  else if (it.subcat) out.subcat_original = it.subcat; // 记录旧值，交给 server 兜底映射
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
  for (const k of ['you_pay', 'claim_steps', 'docs_needed', 'claim_channel', 'cond_why', 'alt_urls', 'verify_level', 'scene']) {
    if (it[k] !== undefined) out[k] = it[k];
  }
  // 丢弃：外部预生成 tags / tags8 / tag_unknown / card6（标签由 server.js 重算；card6 是按卡片六段的展示文案，服务端自有 gain/usage/howto 字段，不重复存）
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
}

function main() {
  const itemsFile = path.join(DIR, 'items.json');
  const fixesFile = path.join(DIR, 'evidence-fixes.json');
  const howtoFile = path.join(DIR3, 'howto-steps.json');
  const hasItems = fs.existsSync(itemsFile);
  const hasFixes = fs.existsSync(fixesFile);
  const hasDir3 = fs.existsSync(DIR3);
  const hasHowto = fs.existsSync(howtoFile);
  console.log(`[merge] 扩源目录：${DIR}${hasDir3 ? ` / ${DIR3}` : ''}`);
  if (!hasItems && !hasFixes && !hasDir3 && !hasHowto) {
    console.log('[merge] 三个目录里都没有 items.json / evidence-fixes.json / thin.json / howto-steps.json —— 本次不合并，退出码 0。');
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
        // 不允许用「空摘录」覆盖已有的真实原文摘录（会把上一轮人工核到的原文弄丢）
        const keepExcerpt = it.evidence && (it.evidence.excerpt || '').length > 30 && !(fx.evidence.excerpt || '').trim();
        if (keepExcerpt) {
          it.evidence = { ...it.evidence, http_status: Number(fx.evidence.http_status) || it.evidence.http_status, checked_at: fx.evidence.checked_at || it.evidence.checked_at };
        } else {
          it.evidence = {
          page_url: fx.evidence.page_url,
          http_status: Number(fx.evidence.http_status) || 0,
          bytes: Number(fx.evidence.bytes) || 0,
          excerpt: fx.evidence.excerpt || '',
          fetch_method: fx.evidence.fetch_method || '',
          checked_at: fx.evidence.checked_at || fx.verified_at || '',
          };
        }
      }
      // 已有 A 级原文的条目，不允许被「未取到原文」的 B/C 复核结果降级
      const strong = it.evidence && (it.evidence.excerpt || '').length > 30 && Number(it.evidence.http_status) === 200;
      if (!strong) {
        if (fx.verify_level && VERIFY_STATUS[fx.verify_level]) it.status = VERIFY_STATUS[fx.verify_level];
        if (fx.verify_level) it.verify_level = fx.verify_level;
      }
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
  if (hasItems || hasDir3) {
    const payload = hasItems ? readJson(itemsFile) : { new_items: [], patches: [] };
    const patches = payload.patches || [];
    if (hasItems) console.log(`[merge] items.json：new_items ${(payload.new_items || []).length} 条 / patches ${patches.length} 条`);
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

    /* ---------------- 3. 多批新增：校验 + 适配 + 去重（跨批 + 与现有） ---------------- */
    const pool = [];
    const pushSource = (label, arr) => {
      for (const it of arr) if (it && it.id) pool.push({ label, it });
    };
    pushSource('items.json', payload.new_items || []);
    if (fs.existsSync(DIR2)) {
      for (const f of fs.readdirSync(DIR2).filter((x) => x.endsWith('.json'))) {
        try {
          const j = readJson(path.join(DIR2, f));
          pushSource(f, arrOf(j));
        } catch (err) {
          report.rejected.push({ id: f, reason: `JSON 解析失败：${err.message}` });
        }
      }
    }
    // 第 3 批目录下的每个 *.json 都是条目数组（thin.json = 薄弱场景 26 条，activities.json = 校园活动补录）；
    // howto-steps.json 不走新增池，只做字段补丁（见第 4 步）
    if (fs.existsSync(DIR3)) {
      for (const f of fs.readdirSync(DIR3).filter((x) => x.endsWith('.json') && x !== 'howto-steps.json')) {
        try {
          // thin.json 沿用上一轮的批次名 thin3.json，便于和已交付的 input-merge 对账
          pushSource(f === 'thin.json' ? 'thin3.json' : f, arrOf(readJson(path.join(DIR3, f))));
        } catch (err) {
          report.rejected.push({ id: f, reason: `JSON 解析失败：${err.message}` });
        }
      }
    }
    report.replacements = [];
    report.pool_size = pool.length;
    report.pool_sources = [...new Set(pool.map((x) => x.label))];
    report.by_batch = {};
    const batch = (label) => (report.by_batch[label] = report.by_batch[label] || { pool: 0, accepted: 0, rejected: 0, dup: 0 });
    for (const { label } of pool) batch(label).pool += 1;

    const acceptedItems = [];
    for (const { label, it } of pool) {
      // 本地修订（重建时不能让上一轮的分类/证据修正丢失）
      if (LOCAL_OVERRIDES[it.id]) Object.assign(it, LOCAL_OVERRIDES[it.id]);

      const missing = REQUIRED.filter((k) => it[k] === undefined || it[k] === null || it[k] === '');
      const hasHowto = it.howto || it.how_to_claim;
      const hasUsage = it.usage || it.use_case;
      const fails = missing.slice();
      if (!hasHowto) fails.push('howto/how_to_claim');
      if (!hasUsage) fails.push('usage/use_case');
      if (fails.length) {
        report.new_rejected += 1;
        batch(label).rejected += 1;
        report.rejected.push({ id: it.id, source: label, reason: `缺字段 ${fails.join('/')}` });
        continue;
      }
      if (!isHttp(it.url) || !isHttp(it.source)) {
        report.new_rejected += 1;
        batch(label).rejected += 1;
        report.rejected.push({ id: it.id, source: label, reason: `url/source 不是官方 http(s)：${it.url}` });
        continue;
      }
      if (!CATS.includes(it.cat)) {
        report.new_rejected += 1;
        report.rejected.push({ id: it.id, source: label, reason: `cat 不在 ${CATS.join('/')}：${it.cat}` });
        continue;
      }
      if (it.entry_type && !ENTRY_TYPES.includes(it.entry_type)) {
        report.new_rejected += 1;
        report.rejected.push({ id: it.id, source: label, reason: `entry_type 非法：${it.entry_type}` });
        continue;
      }

      // 替换：新条目证据更完整时取代旧的空壳条（旧条标下架，保留在数据里可审计）
      const retireId = REPLACEMENTS[it.id];
      if (retireId && byId.has(retireId)) {
        const oldRec = byId.get(retireId);
        absorb(it, oldRec.it);
        report.replacements.push({
          old_id: retireId,
          new_id: it.id,
          old_file: oldRec.file,
          why: REPLACE_WHY[retireId] || '新条目证据更完整',
        });
      }

      // 跨批同一权益（命名差异大，靠别名表兜住）
      const crossAlias = CROSS_BATCH_ALIAS[it.id];
      if (crossAlias && byId.has(crossAlias)) {
        const target = byId.get(crossAlias).it;
        absorb(target, it);
        report.duplicates_merged.push({ new_id: it.id, merged_into: crossAlias, source: label, reason: '跨批同一权益（显式别名），合并字段与证据' });
        batch(label).dup += 1;
        continue;
      }

      // 与现有 163 条同一权益（换 id/链接）
      const alias = SAME_AS_EXISTING[it.id];
      if (alias && byId.has(alias)) {
        const target = byId.get(alias).it;
        absorb(target, it);
        report.duplicates_merged.push({ new_id: it.id, merged_into: alias, source: label, reason: '同一权益（不同 id/链接），保留已有条目并补新证据' });
        batch(label).dup += 1;
        continue;
      }

      // 跨批 / 与现有：先 id，再同链接，再同名
      // 「被替换而标下架」的旧记录不再当命中（否则重跑一次就把上一轮的新条压成重复，越跑越少）
      const usable = (rec) => !rec || rec.it.shelf !== '下架' || !/^被 /.test(rec.it.shelf_why || '');
      const key = `${normName(it.name)}|${normUrl(it.url)}|${it.cat}`;
      const hitId = usable(byId.get(it.id)) ? byId.get(it.id) : null;
      // 同链接只算「疑似」：必须同类目且名称相似，否则是两个不同产品共用落地页（如四川电信两档套餐）
      let hitUrl = null;
      for (const [k, rec] of byNameUrl) {
        if (!k.endsWith(`|${normUrl(it.url)}`)) continue;
        if (!usable(rec)) continue;
        if (rec.it.cat !== it.cat) continue;
        if (nameSim(rec.it.name, it.name) < 0.5) continue;
        hitUrl = rec;
        break;
      }
      const hit = hitId || hitUrl;
      const sameKey = byNameUrl.get(key);
      if (!hit && sameKey && usable(sameKey)) {
        report.duplicates_merged.push({ new_id: it.id, merged_into: sameKey.it.id, source: label, reason: '同名同链接（同类目）', mode: 'absorb' });
      }
      if (hit) {
        const keep = hit.it;
        if (richness(it) > richness(keep)) {
          // 新条目更完整：把新条目转正，旧条目并入
          absorb(it, keep);
          const adaptedW = adaptNew(it);
          const idx = acceptedItems.findIndex((x) => x.id === keep.id);
          const adaptedL = adaptNew({ ...keep, id: `${keep.id}@dup` });
          if (idx >= 0) acceptedItems[idx] = adaptedW;
          else acceptedItems.push(adaptedW);
          byId.set(adaptedW.id, { it: adaptedW, file: 'curated-expansion.json' });
          report.duplicates_merged.push({ new_id: keep.id, merged_into: adaptedW.id, source: label, reason: '同一权益（同链接/同名）且新条目更完整，保留新条目并合并旧条目字段' });
          if (adaptedL) report.merged_away = (report.merged_away || 0) + 1;
        } else {
          absorb(keep, it);
          report.duplicates_merged.push({ new_id: it.id, merged_into: keep.id, source: label, reason: '同一权益（同链接/同名），保留更完整的一条并合并字段' });
        }
        continue;
      }

      const adapted = adaptNew(it);
      batch(label).accepted += 1;
      byId.set(adapted.id, { it: adapted, file: 'curated-expansion.json' });
      byNameUrl.set(`${normName(adapted.name)}|${normUrl(adapted.url)}|${adapted.cat}`, { it: adapted, file: 'curated-expansion.json' });
      acceptedItems.push(adapted);
    }

    // 替换落盘：旧条标「下架」并写明被谁替换（不删数据，可审计；server 加载期排除，不计入总数）
    for (const r of report.replacements) {
      const oldRec = byId.get(r.old_id);
      if (!oldRec) continue;
      oldRec.it.shelf = '下架';
      oldRec.it.shelf_why = `被 ${r.new_id} 替换：${r.why}`;
      if (oldRec.file === 'curated-expansion.json') {
        // 这个文件本次会整文件重写，旧条要显式带着下架标记写回去
        acceptedItems.push(oldRec.it);
        continue;
      }
      const full = path.join(dir, oldRec.file);
      const json = readJson(full);
      const arr = Array.isArray(json) ? json : json.items;
      for (const it of arr) {
        if (it.id === r.old_id) {
          it.shelf = '下架';
          it.shelf_why = oldRec.it.shelf_why;
        }
      }
      if (!CHECK_ONLY) writeData(dir, oldRec.file, json);
    }
    if (report.replacements.length) console.log(`[merge] 替换 ${report.replacements.length} 条（旧条标下架）`);

    const accepted = acceptedItems;
    report.new_accepted = accepted.length;
    if (!CHECK_ONLY) {
      // 幂等：重建 curated-expansion.json = items.json 通过校验的条目 + 第二批全部通过校验的条目
      writeData(dir, 'curated-expansion.json', accepted);
      console.log(`[merge] 已写入 data/curated-expansion.json：${accepted.length} 条（池 ${pool.length}，跨批去重 ${report.duplicates_merged.length}）`);
    }
    report.adaptations.push('多批：items.json + expansion2/*.json 统一走同一套硬门槛与去重；同一权益按完整度（A>B>C、字段数、有无原文）择优保留并合并另一条字段');
    report.adaptations.push('new_items：related_ids 丢弃（交付里的交叉引用不是合并事实，合并只由 hub 同 host 规则产生）；use_case→usage、how_to_claim→howto、verify_level→status、evidence.fetch_method/checked_at→evidence.fetch_method/verified_at、丢弃外部预生成 tags（由 server 重算）、subcat 采信（限 15 值域）、校园活动按入口性质补 entry_type');
  }

  /* ---------------- 4. howto-steps：分步教程落库（按原文拆分，不新增条数） ---------------- */
  const howtoSummary = { reviewed: 0, rewritten: 0, not_splittable: 0, steps_total: 0, applied: 0, distribution: {}, by_step_count: {}, missing: [] };
  if (hasHowto) {
    const pack = readJson(howtoFile);
    const list = arrOf(pack);
    const stepsById = new Map();
    for (const s of list) {
      if (!s || !s.id) continue;
      const steps = Array.isArray(s.howto_steps) ? s.howto_steps : [];
      const status = /已改写/.test(s.status || '') ? 'rewritten' : 'not_splittable';
      stepsById.set(s.id, { steps, status, basis: s.basis || '' });
      if (status === 'rewritten') howtoSummary.rewritten += 1;
      else howtoSummary.not_splittable += 1;
    }
    howtoSummary.reviewed = list.length;
    if (pack.counts && pack.counts.by_cat) howtoSummary.by_cat = pack.counts.by_cat;

    const files2 = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'card-details.json');
    const hit = new Set();
    for (const f of files2) {
      const full = path.join(dir, f);
      let json;
      try {
        json = readJson(full);
      } catch (err) {
        console.log(`[merge] howto：跳过无法解析的 ${f}（${err.message}）`);
        continue;
      }
      const arr = Array.isArray(json) ? json : json.items;
      let dirty = false;
      for (const it of arr) {
        if (!it || !it.id) continue;
        const s = stepsById.get(it.id);
        if (!s) continue;
        it.howto_steps = s.steps;
        it.howto_steps_status = s.status;
        it.howto_basis = s.basis;
        hit.add(it.id);
        dirty = true;
      }
      if (dirty && !CHECK_ONLY) writeData(dir, f, json);
    }
    for (const [id, s] of stepsById) {
      if (!hit.has(id)) {
        howtoSummary.missing.push(id);
        continue;
      }
      howtoSummary.applied += 1;
      if (s.steps.length) {
        howtoSummary.steps_total += s.steps.length;
        howtoSummary.by_step_count[s.steps.length] = (howtoSummary.by_step_count[s.steps.length] || 0) + 1;
      }
    }
    if (pack.counts && pack.counts.step_count_distribution) howtoSummary.delivery_distribution = pack.counts.step_count_distribution;
    howtoSummary.distribution = howtoSummary.by_step_count;
    report.howto = howtoSummary;
    report.adaptations.push('howto-steps：只给已有条目补 howto_steps/howto_steps_status/howto_basis（不新增条数）；status「已改写」→rewritten（3—5 步，含去哪/准备什么/点什么/注意什么 + basis 原文依据），「原文未给步骤」→not_splittable（保持原 howto，不编造步骤）');
    console.log(`[merge] 分步教程：${howtoSummary.applied}/${howtoSummary.reviewed} 条落库，共 ${howtoSummary.steps_total} 步（未拆 ${howtoSummary.not_splittable} 条）`);
    if (howtoSummary.missing.length) console.log(`[merge] 分步教程未命中：${howtoSummary.missing.join(', ')}`);
  }

  console.log('\n===== 合并结果 =====');
  console.log(`新增接收 ${report.new_accepted} 条，拒收 ${report.new_rejected} 条，同权益并入 ${report.duplicates_merged.length} 条，替换 ${(report.replacements || []).length} 条`);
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

  if (!CHECK_ONLY) {
    const snapDir = path.join(ROOT, 'snapshot');
    fs.mkdirSync(snapDir, { recursive: true });
    fs.writeFileSync(
      path.join(snapDir, 'input-merge.json'),
      `${JSON.stringify({ generated_at: report.generated_at, dir: report.dir, dir2: DIR2, dir3: DIR3, pool_size: report.pool_size, new_accepted: report.new_accepted, new_rejected: report.new_rejected, duplicates_merged: report.duplicates_merged, replacements: report.replacements || [], howto: report.howto || null, by_batch: report.by_batch, rejected: report.rejected }, null, 1)}\n`
    );
    console.log('[merge] 输入合并摘要：snapshot/input-merge.json');
  }
  if (REPORT && !CHECK_ONLY) {
    fs.mkdirSync(path.dirname(REPORT), { recursive: true });
    fs.writeFileSync(REPORT, `${JSON.stringify(report, null, 1)}\n`);
    console.log(`[merge] 合并报告：${REPORT}`);
  }
  if (CHECK_ONLY) console.log('[merge] --check 模式：未写任何文件');
}

main();
