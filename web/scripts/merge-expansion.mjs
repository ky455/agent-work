#!/usr/bin/env node
/**
 * 接入外部扩源产物（需求盘点侧交付）：
 *   <dir>/items.json           新增条目数组，合并进 data/curated-expansion.json
 *   <dir>/evidence-fixes.json  对已有条目的证据/条件修正，按 id 打补丁
 *
 * 默认目录：/home/trae/campus-radar/expansion
 * 用法：
 *   node scripts/merge-expansion.mjs                 # 用默认目录
 *   node scripts/merge-expansion.mjs --dir <path>    # 指定目录
 *   node scripts/merge-expansion.mjs --check         # 只校验不写文件
 *
 * 约束（不满足就整条拒收，并打印原因，不编造补齐）：
 *   id / name / cat / url(官方 http(s)) / source / conditions / gain / usage / howto 必填；
 *   cat 只能是 比赛 / 学生福利 / AI额度 / 校园活动；
 *   entry_type 若给出必须 ∈ claim/apply/notice/hub/faq/news；
 *   已存在的 id 或「同名同链接」跳过，不覆盖人工核实版。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const dirArg = args.indexOf('--dir');
const DIR = dirArg >= 0 ? args[dirArg + 1] : '/home/trae/campus-radar/expansion';
const CHECK_ONLY = args.includes('--check');

const CATS = ['比赛', '学生福利', 'AI额度', '校园活动'];
const ENTRY_TYPES = ['claim', 'apply', 'notice', 'hub', 'faq', 'news'];
const REQUIRED = ['id', 'name', 'cat', 'url', 'source', 'conditions', 'gain', 'usage', 'howto'];

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function arrOf(json) {
  return Array.isArray(json) ? json : Array.isArray(json.items) ? json.items : [];
}

function normUrl(u) {
  return String(u || '').trim().replace(/^http:\/\//i, 'https://').replace(/\/+$/, '').toLowerCase();
}

function normName(s) {
  return String(s || '').toLowerCase().replace(/[\s·・（）()【】\[\]、，,。.:：/|-]+/g, '');
}

function dataFiles() {
  const dirs = [path.join(ROOT, 'data'), path.join(ROOT, '..', 'data')];
  const dir = dirs.find((d) => fs.existsSync(d));
  if (!dir) throw new Error('未找到 data/ 目录');
  return { dir, files: fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'card-details.json') };
}

function main() {
  const itemsFile = path.join(DIR, 'items.json');
  const fixesFile = path.join(DIR, 'evidence-fixes.json');
  const hasItems = fs.existsSync(itemsFile);
  const hasFixes = fs.existsSync(fixesFile);

  console.log(`[merge] 扩源目录：${DIR}`);
  if (!hasItems && !hasFixes) {
    console.log('[merge] 目录里没有 items.json / evidence-fixes.json —— 本次不合并，退出码 0。');
    console.log('[merge] 说明：需求盘点侧尚未交付扩源与证据修正文件；脚本已就位，文件到位后直接跑本命令即可。');
    console.log('[merge] 交付格式见脚本头部注释；不满足必填字段的条目会被整条拒收并打印原因。');
    return;
  }

  const { dir, files } = dataFiles();
  const existing = [];
  for (const f of files) {
    if (f === 'curated-expansion.json') continue;
    try {
      for (const it of arrOf(readJson(path.join(dir, f)))) if (it && it.id) existing.push(it);
    } catch (err) {
      console.log(`[merge] 跳过无法解析的 ${f}：${err.message}`);
    }
  }
  const byId = new Set(existing.map((x) => x.id));
  const byNameUrl = new Set(existing.map((x) => `${normName(x.name)}|${normUrl(x.url)}`));

  let accepted = 0;
  let rejected = 0;
  const rejectedDetail = [];
  const outItems = [];

  if (hasItems) {
    const incoming = arrOf(readJson(itemsFile));
    console.log(`[merge] items.json 读到 ${incoming.length} 条`);
    for (const it of incoming) {
      const missing = REQUIRED.filter((k) => !it || it[k] === undefined || it[k] === null || it[k] === '');
      if (missing.length) {
        rejected += 1;
        rejectedDetail.push({ id: it && it.id, reason: `缺字段 ${missing.join('/')}` });
        continue;
      }
      if (!/^https?:\/\//i.test(it.url) || !/^https?:\/\//i.test(it.source)) {
        rejected += 1;
        rejectedDetail.push({ id: it.id, reason: 'url/source 不是官方 http(s) 链接' });
        continue;
      }
      if (!CATS.includes(it.cat)) {
        rejected += 1;
        rejectedDetail.push({ id: it.id, reason: `cat 不在 ${CATS.join('/')} 内：${it.cat}` });
        continue;
      }
      if (it.entry_type && !ENTRY_TYPES.includes(it.entry_type)) {
        rejected += 1;
        rejectedDetail.push({ id: it.id, reason: `entry_type 非法：${it.entry_type}` });
        continue;
      }
      const key = `${normName(it.name)}|${normUrl(it.url)}`;
      if (byId.has(it.id) || byNameUrl.has(key)) {
        rejected += 1;
        rejectedDetail.push({ id: it.id, reason: 'id 或同名同链接已存在，跳过（不覆盖已核实版）' });
        continue;
      }
      byId.add(it.id);
      byNameUrl.add(key);
      outItems.push(it);
      accepted += 1;
    }
  }

  if (!CHECK_ONLY && outItems.length) {
    const target = path.join(dir, 'curated-expansion.json');
    fs.writeFileSync(target, `${JSON.stringify(outItems, null, 1)}\n`);
    console.log(`[merge] 已写入 ${path.relative(ROOT, target)}：${outItems.length} 条`);
  }

  if (hasFixes) {
    const fixes = arrOf(readJson(fixesFile));
    console.log(`[merge] evidence-fixes.json 读到 ${fixes.length} 条修正`);
    let applied = 0;
    for (const fix of fixes) {
      if (!fix || !fix.id) continue;
      let hit = false;
      for (const f of files) {
        if (f === 'curated-expansion.json') continue;
        const full = path.join(dir, f);
        const json = readJson(full);
        const arr = Array.isArray(json) ? json : json.items;
        for (const it of arr) {
          if (it.id !== fix.id) continue;
          for (const [k, v] of Object.entries(fix)) {
            if (k === 'id') continue;
            it[k] = v;
          }
          hit = true;
        }
        if (hit && !CHECK_ONLY) fs.writeFileSync(full, `${JSON.stringify(json, null, 1)}\n`);
        if (hit) break;
      }
      if (hit) applied += 1;
      else rejectedDetail.push({ id: fix.id, reason: 'evidence-fixes 里对应 id 不存在，未应用' });
    }
    console.log(`[merge] 证据修正已应用 ${applied} 条${CHECK_ONLY ? '（--check 只读）' : ''}`);
  }

  console.log(`[merge] 接收 ${accepted} 条，拒收 ${rejected} 条`);
  if (rejectedDetail.length) for (const r of rejectedDetail.slice(0, 20)) console.log(`  - ${r.id}：${r.reason}`);
  if (CHECK_ONLY) console.log('[merge] --check 模式：未写任何文件');
}

main();
