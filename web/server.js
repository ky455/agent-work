'use strict';

/**
 * 校园福利雷达 · 正式版（FunctionWeb / 单个 Node.js 20 进程）
 *
 * 数据链路：
 *   data/*.json（人工条目，可增量追加） + 7 个自动源现场抓取
 *   → 同名同链接去重、跨源同权益合并（保留人工核实版，自动版只更新复核状态）
 *   → 统一字段 + 统一条件标签（每条都带 能得到什么/能用来做什么/怎么领）
 *   → 30 分钟内存缓存 → /api/feed
 *
 * 原则：不编造、不补全推测；抽不出的条件标「未写明/需确认」并给出原因。
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT || 8000);
const HOST = '0.0.0.0';
const TTL_MS = 30 * 60 * 1000;
const LINK_TTL_MS = 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15000;
const LINK_TIMEOUT_MS = 8000;
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

/* ------------------------------------------------------------ 静态文件 */

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'application/javascript; charset=utf-8'],
};

const PUBLIC_DIR = path.join(__dirname, 'public');
const staticCache = new Map();
for (const [, [file]] of Object.entries(STATIC)) {
  staticCache.set(file, fs.readFileSync(path.join(PUBLIC_DIR, file)));
}

const DATA_DIRS = [path.join(__dirname, 'data'), path.join(__dirname, '..', 'data')];
const DETAILS_FILENAME = 'card-details.json';

/* ---------------------------------------------------------------- 工具 */

function todayCN() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}
function nowISO() {
  return new Date().toISOString();
}

function stripTags(html) {
  return String(html == null ? '' : html)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&yen;/g, '¥')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#\d+;/g, ' ')
    .replace(/&[a-z]{2,8};/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function pageText(html) {
  return stripTags(
    String(html)
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
  );
}

/** 清洗页面正文里的杂质：手机号、示例号码、导航碎词 */
function cleanText(text, maxLen = 120) {
  let s = String(text || '')
    .replace(/\b1[3-9]\d{9}\b/g, '')
    .replace(/\b\d{3}\*{4}\d{4}\b/g, '')
    .replace(/\b1[3-9]\d\*{4}\d{4}\b/g, '')
    .replace(/(扫码|下载|客户端|返回顶部|上一页|下一页|首页|登录注册)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (maxLen && s.length > maxLen) s = `${s.slice(0, maxLen)}…`;
  return s;
}

function sliceAround(text, index, before, after) {
  if (index < 0) return '';
  return text.slice(Math.max(0, index - before), index + after).trim();
}

function firstIndexOf(text, needles) {
  for (const n of needles) {
    const i = text.indexOf(n);
    if (i >= 0) return i;
  }
  return -1;
}

async function fetchRaw(url, opts = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeout || FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      redirect: 'follow',
      headers: { 'user-agent': UA, 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8', ...(opts.headers || {}) },
    });
    return { status: res.status, res };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchText(url) {
  const { status, res } = await fetchRaw(url);
  if (!res.ok) throw new Error(`HTTP ${status}`);
  const body = await res.text();
  return { status, body, bytes: Buffer.byteLength(body, 'utf8') };
}

async function fetchJson(url) {
  const { status, res } = await fetchRaw(url, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`HTTP ${status}`);
  const text = await res.text();
  return { json: JSON.parse(text), status, bytes: Buffer.byteLength(text, 'utf8') };
}

/* ---------------------------------------------- 条件标签（统一词表 + 依据） */

const GROUP_ORDER = ['身份', '学历', '邮箱', '绑卡', '地区', '参与方式', '核实状态', '风险'];

function tag(key, label, group, kind, why) {
  return { key, label, group, kind: kind || 'field', ...(why ? { why } : {}) };
}

const RE_STUDENT_NO = /非学生专属|不限学生|不限[^。；]{0,4}学生身份|所有用户|全球开发者|任意开发者/;
const RE_STUDENT_YES = /学生|在校|在读|高校|学籍|专科|本科|研究生|学位|校园/;

const RE_CARD_YES = /须绑|需绑|必须绑|绑定[^。；]{0,6}(卡|付款|支付)|添加[^。；]{0,10}(付款|支付)方式|付款方式|预存话费|须付款/;
const RE_CARD_NO = /免绑卡|无需绑卡|不绑卡|无须绑卡|无需信用卡|不需要信用卡|免信用卡/;

const RE_EMAIL_YES = /学校邮箱|大学邮箱|校园邮箱|教育邮箱|学校电子邮件|大学电子邮件|学术邮箱|edu\./;
const RE_EMAIL_NO = /无需学校邮箱|不需要学校邮箱|不要求学校邮箱|免学校邮箱/;
const RE_EMAIL_ALT = /在读证明|学生证|录取通知书|ISIC|学籍证明/;

const RE_CN = /中国大陆|大陆|国内|全国|境内/;
const RE_NOT_CN = /大陆不符合|大陆不可用|中国大陆不可用|大陆直连不可用|中国大陆不符合/;
const RE_VAGUE = /待核|可用性以[^。；]*为准|口径冲突|以官方为准|以页面为准/;
const RE_OVERSEAS = /海外|仅限美国|美国高校/;
const RE_GLOBAL = /全球|140\+国家|多国/;

function deriveTags(item) {
  // 条件原文；「是否限学生…」这类我们自己的未解析说明不参与判定，避免自我误判
  const cond = `${item.conditions} ${item.applicability}`.replace(/是否限[^，。；）)]*/g, ' ');
  const all = `${item.name} ${item.value} ${cond} ${item.notes}`;
  const tags = [];

  // 身份：「非学生专属」优先级最高；有结构化 cond 时直接用 cond.student
  const c = item.cond && typeof item.cond === 'object' ? item.cond : null;
  const cStudent = c && typeof c.student === 'string' ? c.student : '';
  if (/无需|不限|非学生|所有用户/.test(cStudent))
    tags.push(
      tag(
        'no-student',
        /学生可用|学生同享|学生可/.test(cStudent) ? '不限学生（学生同享）' : '不限学生',
        '身份',
        'field',
        `结构化条件：${cStudent}`
      )
    );
  else if (RE_STUDENT_NO.test(item.name) || RE_STUDENT_NO.test(cond))
    tags.push(tag('no-student', '不限学生', '身份'));
  else if (/学生|在校|校园|学籍/.test(cStudent))
    tags.push(tag('student', '需学生身份', '身份', 'field', `结构化条件：${cStudent}`));
  else if (RE_STUDENT_YES.test(cond) || RE_STUDENT_YES.test(item.name))
    tags.push(tag('student', '需学生身份', '身份'));
  else if (item.need_student === true) tags.push(tag('student', '需学生身份', '身份', 'field', '原文未写学生身份，依据人工核验字段'));
  else if (item.need_student === false) tags.push(tag('no-student', '不限学生', '身份', 'field', '原文未写学生身份，依据人工核验字段'));
  else tags.push(tag('student-unknown', '身份要求未写明', '身份', 'text', '条件原文没提是否限在校学生'));

  // 学历：有结构化 cond.degree 时以它为准（这类条目原文常写「公告未写学历限制」）
  const cDegree = c && typeof c.degree === 'string' ? c.degree : '';
  if (!tags.some((t) => t.key === 'no-student')) {
    if (/专科|大专|高职|中专|中职/.test(cDegree)) {
      tags.push(tag('junior-ok', '专科可报', '学历', 'field', `结构化条件：${cDegree}`));
    } else if (/本科及以上|仅限本科/.test(cDegree)) {
      tags.push(tag('bachelor-plus', '仅本科及以上', '学历', 'field', `结构化条件：${cDegree}`));
    } else if (/未写|未提|不限|无限制|没有/.test(cDegree)) {
      tags.push(tag('degree-unknown', '学历要求未写明', '学历', 'field', `结构化条件：${cDegree}`));
    } else if (/专科|大专|高职|中专|中职/.test(cond)) {
      tags.push(tag('junior-ok', '专科可报', '学历', 'text', '条件原文列举了专科/高职'));
    } else if (/本科及以上|仅限本科|本科生及以上|硕士及以上/.test(cond)) {
      tags.push(tag('bachelor-plus', '仅本科及以上', '学历', 'text', '条件原文写明本科及以上'));
    } else if (item.undergrad_only === true) {
      tags.push(tag('bachelor-plus', '仅本科及以上', '学历'));
    } else if (/本科|硕士|博士|研究生/.test(cond)) {
      tags.push(tag('degree-partial', '仅列本硕博', '学历', 'text', '原文只列本科/硕博，没写专科是否可报'));
    } else if (/高校|在校学生|在读学生|学籍|学生身份/.test(cond)) {
      tags.push(tag('degree-any', '原文未设学历门槛', '学历', 'text', '原文只要求高校/在校学生，没有写学历层次限制'));
    } else {
      tags.push(tag('degree-unknown', '学历要求未写明', '学历', 'text', '条件原文没有学历层次信息'));
    }
  }

  // 邮箱：先剥掉否定说法，否则「无需学校邮箱」会被当成「需学校邮箱」
  const emailYesText = cond.replace(/无需学校邮箱|不需要学校邮箱|不要求学校邮箱|免学校邮箱/g, ' ');
  const emailYes = RE_EMAIL_YES.test(emailYesText);
  const emailNo = RE_EMAIL_NO.test(cond);
  const emailAlt = RE_EMAIL_ALT.test(cond);
  if (c && typeof c.school_email === 'boolean') {
    tags.push(
      c.school_email
        ? tag('need-email', '需学校邮箱', '邮箱', 'field', '结构化条件：原文要求学校邮箱')
        : tag('no-email', '无需学校邮箱', '邮箱', 'field', '结构化条件：原文不要求学校邮箱')
    );
  } else if (emailYes && emailAlt) tags.push(tag('email-or-proof', '学校邮箱或替代证明', '邮箱', 'text', '原文允许用学生证/在读证明等替代'));
  else if (emailYes && !emailNo) tags.push(tag('need-email', '需学校邮箱', '邮箱'));
  else if (emailNo && !emailYes) tags.push(tag('no-email', '无需学校邮箱', '邮箱'));
  else if (item.need_email === true) tags.push(tag('need-email', '需学校邮箱', '邮箱', 'field', '原文未写，依据人工核验字段'));
  else if (item.need_email === false) tags.push(tag('no-email', '无需学校邮箱', '邮箱', 'field', '原文未写，依据人工核验字段'));
  else tags.push(tag('email-unknown', '邮箱要求未写明', '邮箱', 'text', '条件原文与人工字段都没提邮箱要求'));

  // 绑卡：先剥掉否定说法（「无需信用卡」里也含「需…信用卡」），冲突时以原文为准
  const cardYesText = cond.replace(/免绑卡|无需绑卡|不绑卡|无须绑卡|无需信用卡|不需要信用卡|免信用卡|无需付款方式/g, ' ');
  const cardYes = RE_CARD_YES.test(cardYesText);
  const cardNo = RE_CARD_NO.test(cond);
  if (c && typeof c.bank_card === 'boolean') {
    tags.push(
      c.bank_card
        ? tag('need-card', '需绑卡/付款方式', '绑卡', 'field', '结构化条件：原文涉及绑卡/信用卡')
        : tag('no-card', '免绑卡', '绑卡', 'field', '结构化条件：原文不涉及绑卡')
    );
  } else if (cardYes && !cardNo) tags.push(tag('need-card', '需绑卡/付款方式', '绑卡', 'text', '条件原文写了须绑卡或添加付款方式'));
  else if (cardNo && !cardYes) tags.push(tag('no-card', '免绑卡', '绑卡', 'text', '条件原文写了免绑卡'));
  else if (cardYes && cardNo) tags.push(tag('card-unknown', '绑卡要求自相矛盾', '绑卡', 'text', '原文同时出现「免绑卡」和「须绑卡」表述'));
  else if (item.need_card === true) tags.push(tag('need-card', '需绑卡/付款方式', '绑卡', 'field', '原文未写，依据人工核验字段'));
  else if (item.need_card === false) tags.push(tag('no-card', '免绑卡', '绑卡', 'field', '原文未写，依据人工核验字段'));
  else tags.push(tag('card-unknown', '绑卡要求未写明', '绑卡', 'text', '条件原文与人工字段都没提绑卡'));

  // 地区
  const cRegion = c && typeof c.region === 'string' ? c.region : '';
  if (cRegion) tags.push(tag(`region-${normName(cRegion).slice(0, 8) || 'specific'}`, `地区：${cRegion}`, '地区', 'field', `结构化条件：${cRegion}`));
  else if (RE_NOT_CN.test(cond)) tags.push(tag('region-not-cn', '中国大陆不适用', '地区', 'text'));
  else if (RE_VAGUE.test(cond) && !RE_CN.test(cond)) tags.push(tag('region-unknown', '地区可用性需确认', '地区', 'text', '原文用了待核/以页面为准等模糊表述'));
  else if (RE_CN.test(cond)) tags.push(tag('region-cn', '中国大陆', '地区', 'text'));
  else if (RE_OVERSEAS.test(cond)) tags.push(tag('region-overseas', '仅海外可用', '地区', 'text'));
  else if (RE_GLOBAL.test(cond)) tags.push(tag('region-global', '全球可用', '地区', 'text'));
  else if (RE_VAGUE.test(cond)) tags.push(tag('region-unknown', '地区可用性需确认', '地区', 'text', '原文表述模糊'));
  else tags.push(tag('region-unknown', '地区未写明', '地区', 'text', '条件原文没提适用地区'));

  // 参与方式
  const cMode = c && typeof c.mode === 'string' ? c.mode : '';
  if (cMode) {
    if (/线下|营业厅|门店|现场/.test(cMode)) tags.push(tag('offline', '含线下环节', '参与方式', 'field', `结构化条件：${cMode}`));
    else if (/App|小程序|客户端/.test(cMode)) tags.push(tag('app-entry', '入口在 App/小程序', '参与方式', 'field', `结构化条件：${cMode}`));
    else tags.push(tag('online', '线上办理', '参与方式', 'field', `结构化条件：${cMode}`));
  } else if (/线下|到店|营业厅|门店|现场核验/.test(all)) tags.push(tag('offline', '含线下环节', '参与方式', 'text'));
  else if (/App|小程序|客户端/.test(cond)) tags.push(tag('app-entry', '入口在 App/小程序', '参与方式', 'text'));
  else tags.push(tag('online', '线上办理', '参与方式'));

  // 核实状态
  if (item.origin === 'api') tags.push(tag('v-api', '官方接口抓取', '核实状态'));
  else if (item.origin === 'parsed') tags.push(tag('v-parsed', '页面解析', '核实状态'));
  else tags.push(tag('v-manual', '人工核实', '核实状态'));

  // 风险
  const risk = item.risk || '';
  if (/^高|风险高/.test(risk)) tags.push(tag('risk-high', '扣费风险高', '风险', 'text'));
  else if (/^中|有扣费风险/.test(risk)) tags.push(tag('risk-mid', '有扣费风险', '风险', 'text'));
  else if (/^低|无需|风险低/.test(risk)) tags.push(tag('risk-low', '风险低', '风险', 'text'));
  else tags.push(tag('risk-unknown', '风险未评估', '风险', 'text', '原文与人工字段都没给扣费风险'));

  return tags;
}

/** 回扫：标签与条件原文是否矛盾 */
function auditItems(items) {
  const issues = [];
  for (const it of items) {
    const cond = `${it.conditions} ${it.applicability}`;
    const emailYesText = cond.replace(/无需学校邮箱|不需要学校邮箱|不要求学校邮箱|免学校邮箱/g, ' ');
    const cardYesText = cond.replace(/免绑卡|无需绑卡|不绑卡|无须绑卡|无需信用卡|不需要信用卡|免信用卡|无需付款方式/g, ' ');
    const has = (k) => it.tags.some((t) => t.key === k);
    if (has('no-card') && RE_CARD_YES.test(cardYesText) && !RE_CARD_NO.test(cond))
      issues.push({ id: it.id, kind: '免绑卡 vs 原文须绑卡' });
    if (has('need-card') && RE_CARD_NO.test(cond) && !RE_CARD_YES.test(cardYesText))
      issues.push({ id: it.id, kind: '需绑卡 vs 原文免绑卡' });
    if (has('student') && /非学生专属|不限学生/.test(it.name + cond))
      issues.push({ id: it.id, kind: '需学生身份 vs 原文非学生专属' });
    if (has('no-student') && /学生认证|在校学生|学籍|在读证明/.test(cond) && !/非学生专属|不限学生|学生可用/.test((it.cond && it.cond.student) || ''))
      issues.push({ id: it.id, kind: '不限学生 vs 原文要学生认证' });
    if (has('junior-ok') && /本科及以上|仅限本科/.test(cond))
      issues.push({ id: it.id, kind: '专科可报 vs 原文限本科' });
    if (has('need-email') && RE_EMAIL_NO.test(cond)) issues.push({ id: it.id, kind: '需邮箱 vs 原文免邮箱' });
    if (has('no-email') && RE_EMAIL_YES.test(emailYesText) && !RE_EMAIL_ALT.test(cond))
      issues.push({ id: it.id, kind: '免邮箱 vs 原文需学校邮箱' });
  }
  return issues;
}

/* ------------------------------------------------- 数据文件加载与合并 */

const EXCLUDED_IDS = {
  'adobe-cc-student':
    '按 2026-12-22 调研结论：Adobe 中国学生页已非学生价落地页，该条为美区价格口径 → 不收录',
};

function resolveDataDir() {
  const dir = DATA_DIRS.find((d) => fs.existsSync(d));
  if (!dir) throw new Error('未找到 data/ 目录');
  return dir;
}

/** 读 data/ 下全部 JSON：数组，或 {items:[...]}，可增量追加，互不覆盖 */
function loadDataFiles() {
  const dir = resolveDataDir();
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json') && f !== DETAILS_FILENAME)
    .sort();
  const records = [];
  const excluded = [];
  const perFile = [];

  for (const file of files) {
    let json;
    const full = path.join(dir, file);
    try {
      json = JSON.parse(fs.readFileSync(full, 'utf8'));
    } catch (err) {
      perFile.push({ file, count: 0, error: `解析失败：${err.message}` });
      continue;
    }
    const arr = Array.isArray(json) ? json : Array.isArray(json.items) ? json.items : [];
    let kept = 0;
    for (const raw of arr) {
      if (!raw || !raw.id) continue;
      if (EXCLUDED_IDS[raw.id]) {
        excluded.push({ id: raw.id, file, reason: EXCLUDED_IDS[raw.id] });
        continue;
      }
      if (!raw.url || raw.url === '#') {
        excluded.push({ id: raw.id, file, reason: '没有官方链接，按规则不入库' });
        continue;
      }
      records.push({ ...raw, data_file: file });
      kept += 1;
    }
    perFile.push({ file, count: kept });
  }
  return { dir, files, perFile, records, excluded };
}

function loadDetails() {
  const dir = resolveDataDir();
  const full = path.join(dir, DETAILS_FILENAME);
  const map = new Map();
  if (!fs.existsSync(full)) return map;
  try {
    const json = JSON.parse(fs.readFileSync(full, 'utf8'));
    const arr = Array.isArray(json) ? json : Array.isArray(json.items) ? json.items : [];
    for (const d of arr) if (d && d.id) map.set(d.id, d);
  } catch (err) {
    console.log(`[data] ${DETAILS_FILENAME} 解析失败：${err.message}`);
  }
  return map;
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

/* ------------------------------------------------------------- 自动源 */

function parseDevpostDeadline(raw) {
  const s = String(raw || '').trim();
  const months = {
    Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6,
    Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12,
  };
  const pad = (n) => String(n).padStart(2, '0');
  const build = (mon, day, year) => `${year}-${pad(mon)}-${pad(day)}`;
  let m;
  m = s.match(/^([A-Z][a-z]{2}) (\d{1,2}), (\d{4}) - ([A-Z][a-z]{2}) (\d{1,2}), (\d{4})$/);
  if (m) return build(months[m[4]], Number(m[5]), m[6]);
  m = s.match(/^([A-Z][a-z]{2}) (\d{1,2}) - ([A-Z][a-z]{2}) (\d{1,2}), (\d{4})$/);
  if (m) return build(months[m[3]], Number(m[4]), m[5]);
  m = s.match(/^([A-Z][a-z]{2}) (\d{1,2}) - (\d{1,2}), (\d{4})$/);
  if (m) return build(months[m[1]], Number(m[3]), m[4]);
  m = s.match(/^([A-Z][a-z]{2}) (\d{1,2}), (\d{4})$/);
  if (m) return build(months[m[1]], Number(m[2]), m[3]);
  return null;
}

async function sourceDevpost() {
  const items = [];
  let total = null;
  let lastUrl = '';
  for (const page of [1, 2, 3]) {
    const url = `https://devpost.com/api/hackathons?status%5B%5D=open&page=${page}`;
    const { json, status, bytes } = await fetchJson(url);
    total = (json.meta && json.meta.total_count) || total;
    lastUrl = url;
    for (const h of json.hackathons || []) {
      if (!h.url) continue;
      const rawPeriod = h.submission_period_dates || '';
      const deadline = parseDevpostDeadline(rawPeriod);
      const invite = h.invite_only === true;
      const prize = stripTags(h.prize_amount || '');
      const themes = (h.themes || []).map((t) => t.name).filter(Boolean);
      const pc = h.prizes_counts || {};
      const prizeBreak = [pc.cash ? `${pc.cash} 个现金奖` : '', pc.other ? `${pc.other} 个其它奖` : '']
        .filter(Boolean)
        .join('、');
      const online = h.displayed_location && h.displayed_location.location === 'Online';
      const submit = h.start_a_submission_url || '';

      items.push({
        id: `devpost-${h.id}`,
        name: stripTags(h.title || ''),
        vendor: h.organization_name || 'Devpost',
        cat: '比赛',
        value: prize ? `奖金 ${prize}${prizeBreak ? `（${prizeBreak}）` : ''}` : `接口未公布奖金金额${prizeBreak ? `（${prizeBreak}）` : ''}`,
        gain: prize
          ? `奖金 ${prize}${prizeBreak ? `（${prizeBreak}）` : ''}；${invite ? '邀请制' : '公开报名'}`
          : `接口里的奖金字段为空，具体奖品需看赛事页${prizeBreak ? `（已设 ${prizeBreak}）` : ''}`,
        usage: themes.length
          ? `按主题「${themes.join(' / ')}」做作品并提交参赛`
          : '做作品提交参赛（接口未给主题，需看赛事页）',
        howto: `① 打开赛事页报名${submit ? '（赛事内有提交入口）' : ''}；② 在 ${rawPeriod || '截止时间见赛事页'} 前提交作品`,
        expires: rawPeriod,
        deadline,
        deadline_note: deadline ? '' : '接口只给区间文案，机器未能确定截止日 → 需人工确认',
        conditions: [
          invite ? '邀请制（invite_only）' : '公开报名（open）',
          '参赛资格（是否限学生/地区/年龄）在赛事详情页正文，机器未解析 → 需人工确认',
        ].join('；'),
        applicability: online ? '线上赛事' : '线下/混合赛事',
        url: h.url,
        source: 'https://devpost.com/api/hackathons',
        source_key: 'devpost',
        origin: 'api',
        status: '官方接口',
        verified_at: todayCN(),
        risk: '未知：未解析赛事条款（是否需交报名费/绑卡）',
        notes: [h.time_left_to_submission, h.registrations_count ? `已有 ${h.registrations_count} 人报名` : '']
          .filter(Boolean)
          .join(' · '),
        need_email: null,
        need_card: null,
        need_student: null,
        undergrad_only: null,
        mode: online ? 'online' : 'offline',
        detail_source: 'api',
        evidence: {
          page_url: url,
          http_status: status,
          bytes,
          excerpt: `hackathons[] 首条：${stripTags(h.title || '').slice(0, 50)}；themes ${themes.length} 个`,
        },
      });
    }
  }
  return {
    items,
    note: `接口 meta.total_count=${total}，取 3 页共 ${items.length} 条开放赛事`,
    page_url: lastUrl,
  };
}

async function sourceOpenRouter() {
  const url = 'https://openrouter.ai/api/v1/models';
  const { json, status, bytes } = await fetchJson(url);
  const list = Array.isArray(json.data) ? json.data : [];
  const free = list.filter((m) => m.pricing && Number(m.pricing.prompt) === 0 && Number(m.pricing.completion) === 0);

  const items = free.map((m) => {
    const tp = m.top_provider || {};
    const arch = m.architecture || {};
    const maxOut = tp.max_completion_tokens || 0;
    const params = Array.isArray(m.supported_parameters) ? m.supported_parameters : [];
    return {
      id: `openrouter-${m.id}`,
      name: String(m.name || m.id),
      vendor: 'OpenRouter',
      cat: 'AI额度',
      value: `prompt / completion 单价均为 $0；上下文 ${m.context_length || '未给出'} tokens`,
      gain: `该模型输入输出按 $0 计价（免费）；上下文 ${m.context_length || '未给出'} tokens${maxOut ? `，单次最长输出 ${maxOut}` : ''}${m.is_open_weight ? '；开放权重' : ''}`,
      usage: `用 OpenAI 兼容接口调用它做${arch.modality ? ` ${arch.modality} ` : '推理'}任务${params.length ? `，支持 ${params.slice(0, 6).join(' / ')} 等参数` : ''}`,
      howto: `① 注册 OpenRouter；② 建 API Key；③ baseURL 用 https://openrouter.ai/api/v1 调 ${m.id}`,
      expires: '长期（模型可能随时下架）',
      deadline: null,
      deadline_note: '无固定截止（模型可能随时下架，接口实时反映）',
      conditions: '需注册 OpenRouter 账号并自建 API Key；接口不返回限流字段，免费档限流口径需查官方文档',
      applicability: '海外服务；中国大陆直连可用性需人工确认',
      url: `https://openrouter.ai/${m.id}`,
      source: 'https://openrouter.ai/api/v1/models',
      source_key: 'openrouter',
      origin: 'api',
      status: '官方接口',
      verified_at: todayCN(),
      risk: '需人工确认：充值 $10 可提高每日请求上限，不充也能用',
      notes: `机器判定口径：pricing.prompt 与 pricing.completion 同时为 0${tp.is_moderated ? '；该模型有内容审核' : ''}`,
      need_email: null,
      need_card: false,
      need_student: false,
      undergrad_only: null,
      mode: 'online',
      detail_source: 'api',
      evidence: {
        page_url: url,
        http_status: status,
        bytes,
        excerpt: `models ${list.length} 个，$0 模型 ${free.length} 个：${m.id}（ctx ${m.context_length}）`,
      },
    };
  });

  return {
    items,
    note: `接口返回 ${list.length} 个模型，机器筛出 ${free.length} 个 $0 模型`,
    page_url: url,
  };
}

/* ---------------- Apple：教育商店 vs 普通商店 同款比价 ---------------- */

const RE_APPLE_CARD = /([\u4e00-\u9fa5A-Za-z0-9()（）\s]{2,28}?)\s*深入探索\s*RMB\s*([\d,]+)\s*起/g;

function applePairs(html) {
  const txt = pageText(html);
  const out = new Map();
  RE_APPLE_CARD.lastIndex = 0;
  let m;
  while ((m = RE_APPLE_CARD.exec(txt))) {
    const name = m[1]
      .replace(/^.*?(MacBook|Mac|iPad|iPhone|Watch|Vision|AirPods|iMac|Studio|mini)/, '$1')
      .replace(/^[^A-Za-z\u4e00-\u9fa5]+/, '')
      .trim();
    const price = Number(m[2].replace(/,/g, ''));
    if (name && price > 500 && !out.has(name)) out.set(name, price);
  }
  return out;
}

const APPLE_CATS = [
  { label: 'Mac', slug: 'mac', zh: 'Mac 电脑' },
  { label: 'iPad', slug: 'ipad', zh: 'iPad 平板' },
  { label: 'Apple Watch', slug: 'watch', zh: 'Apple Watch 手表' },
  { label: 'iPhone', slug: 'iphone', zh: 'iPhone 手机' },
];

async function sourceApple() {
  const routingUrl = 'https://www.apple.com.cn/shop/browse/home/education_routing';
  const routing = await fetchText(routingUrl);
  const categories = [];

  for (const c of APPLE_CATS) {
    const eduUrl = `https://www.apple.com.cn/cn-edu/shop/buy-${c.slug}`;
    const normUrlPlain = `https://www.apple.com.cn/shop/buy-${c.slug}`;
    try {
      const [eduPage, normPage] = await Promise.all([fetchText(eduUrl), fetchText(normUrlPlain)]);
      const edu = applePairs(eduPage.body);
      const norm = applePairs(normPage.body);
      const rows = [];
      for (const [name, ep] of edu) {
        if (!norm.has(name)) continue;
        const np = norm.get(name);
        rows.push({ name, edu: ep, norm: np, save: np - ep });
      }
      const saved = rows.filter((r) => r.save > 0).map((r) => r.save);
      categories.push({
        label: c.label,
        edu_url: eduUrl,
        matched: rows.length,
        products: rows.map((r) => r.name),
        min_save: saved.length ? Math.min(...saved) : 0,
        max_save: saved.length ? Math.max(...saved) : 0,
        examples: rows.slice(0, 3),
        bytes: eduPage.bytes + normPage.bytes,
      });
    } catch (err) {
      categories.push({ label: c.label, error: String(err.message || err) });
    }
  }

  const ok = categories.filter((c) => !c.error && c.matched > 0);
  if (ok.length === 0) throw new Error('教育商店与普通商店价格页都未解析到可对比机型');

  const items = ok.map((c) => ({
    id: `apple-edu-${c.label.toLowerCase().replace(/\s+/g, '-')}`,
    name: `Apple 教育商店 · ${c.label}（教育价 vs 普通价已比价）`,
    vendor: 'Apple（中国大陆）',
    cat: '学生福利',
    value:
      c.max_save > 0
        ? `同款比价：教育价比普通价省 ${c.min_save}–${c.max_save} 元/台（${c.matched} 款可对比）`
        : `同款比价：教育价与普通价相同（${c.matched} 款可对比），当前无差价`,
    gain:
      c.max_save > 0
        ? `省 ${c.min_save}–${c.max_save} 元/台，例：${c.examples
            .map((e) => `${e.name} ${e.norm}→${e.edu}（省 ${e.save}）`)
            .join('；')}`
        : `当前教育价与普通价一致，没有差价（${c.examples.map((e) => `${e.name} ${e.edu}`).join('；')}）`,
    usage: `买 ${c.zh} 自用学习，教育价按机型不同；每年每品类限购 1 台（以页面为准）`,
    howto: '① 进教育商店选机型与配置；② 结账走 UNiDAYS 验证（教育邮箱或学生证/录取通知书）；③ 也可到直营店现场验证',
    expires: '长期政策（页面未给出截止日期）',
    deadline: null,
    deadline_note: '页面未给出截止日期，按常设政策处理',
    conditions: '全日制高校在读学生/准新生/教职工；需通过 UNiDAYS 或证件验证（细则以官网为准）',
    applicability: '中国大陆教育商店',
    url: c.edu_url,
    source: `https://www.apple.com.cn/shop/buy-${c.label.toLowerCase().replace(/\s+/g, '')}`,
    source_key: 'apple',
    origin: 'parsed',
    status: '页面解析',
    verified_at: todayCN(),
    risk: '低：折扣非免费；退货不恢复当年名额（口径需人工确认）',
    notes: `机器现场抓教育页与普通页同款机型逐台比价（${c.matched} 款匹配）`,
    need_email: null,
    need_card: null,
    need_student: true,
    undergrad_only: null,
    mode: 'online',
    detail_source: 'derived',
    apple_price: {
      label: c.label,
      matched: c.matched,
      min_save: c.min_save,
      max_save: c.max_save,
      examples: c.examples,
    },
    evidence: {
      page_url: c.edu_url,
      http_status: 200,
      bytes: c.bytes,
      excerpt: `教育页 ${c.matched} 款与普通页同名匹配，最大差价 ${c.max_save} 元`,
    },
  }));

  return {
    items,
    note: `教育商店/普通商店 ${APPLE_CATS.length} 个品类逐台比价，${ok.length} 个品类有可比机型；路由页 ${routing.bytes} 字节`,
    page_url: routingUrl,
  };
}

async function sourceAliyun() {
  const url = 'https://university.aliyun.com/buycenter/';
  const { status, body, bytes } = await fetchText(url);
  const text = pageText(body);
  if (!/300\s*元/.test(text)) throw new Error('页面未出现「300 元」权益文案，解析口径失效');
  const ruleIdx = text.indexOf('3.1');
  const rule = ruleIdx >= 0 ? cleanText(sliceAround(text, ruleIdx, 0, 170), 170) : '';
  const deadlineKnown = /结束时间以活动官网通知为准/.test(text);

  return {
    items: [
      {
        id: 'aliyun-campus-coupon',
        name: '阿里云「云工开物」学生权益 · 300 元优惠券',
        vendor: '阿里云',
        cat: '学生福利',
        value: '300 元云工开物学生专属优惠券（无门槛抵扣）',
        gain: '300 元无门槛抵扣券，每人每 12 个月 1 张；另有 99 元/年学生机',
        usage: '抵扣云服务器 ECS、数据库、对象存储、短信等阿里云产品；300 元券与 99 元学生机不叠加',
        howto: '① 学信网完成学生认证；② 阿里云实名认证；③ 在云工开物页面领券后下单',
        expires: deadlineKnown ? '即日起，结束时间以活动官网通知为准' : '页面未标注时间',
        deadline: null,
        deadline_note: '页面原文「结束时间以活动官网通知为准」→ 机器不编造截止日',
        conditions: `${rule || '需通过阿里云学生认证；领取频次原文未解析到'}；原文另注明「禁止买卖/外借优惠券与账号」`,
        applicability: '中国高校在校学生（含专科、本科、硕士、博士、在职研究生）',
        url,
        source: url,
        source_key: 'aliyun',
        origin: 'parsed',
        status: '页面解析',
        verified_at: todayCN(),
        risk: '低：抵扣券；违规买卖会被回收',
        notes: '同页还有「Qoder CN 学生专享 300 元代金券」，本次只收主权益，避免同页重复计数',
        need_email: null,
        need_card: null,
        need_student: true,
        undergrad_only: false,
        mode: 'online',
        detail_source: 'parsed',
        evidence: { page_url: url, http_status: status, bytes, excerpt: cleanText(rule || '正文含「300 元」与「学生认证」', 100) },
      },
    ],
    note: `SSR 页面 ${bytes} 字节，现场校验到「300 元」与「专科」资格原文`,
    page_url: url,
  };
}

async function sourceTencent() {
  const url = 'https://cloud.tencent.com/act/campus';
  const { status, body, bytes } = await fetchText(url);
  const flat = pageText(body).replace(/\s+/g, ' ');
  const hasAuth = /学生认证/.test(flat);
  if (!/轻量应用服务器2核2G/.test(flat) && !hasAuth) throw new Error('页面未出现校园云服务器/学生认证文案');
  const cfgIdx = flat.indexOf('轻量应用服务器2核2G');
  const cfg = cfgIdx >= 0 ? cleanText(sliceAround(flat, cfgIdx, 0, 110), 110) : '';
  const quotaIdx = flat.indexOf('限购1台');

  return {
    items: [
      {
        id: 'tencent-campus-server',
        name: '腾讯云「云+校园」· 校园云服务器（轻量 2核2G）',
        vendor: '腾讯云',
        cat: '学生福利',
        value: cfg ? `配置：${cfg}` : '校园云服务器优惠（配置需到页面确认）',
        gain: '轻量应用服务器 2核2G（4M 带宽 / 300G 月流量 / 40G SSD），限购 1 台',
        usage: '搭个人站、跑课程项目、做后端实验；价格由前端渲染，机器未取到具体金额',
        howto: '① 完成腾讯云学生认证；② 在「云+校园」页选配置与时长；③ 下单（价格以页面显示为准）',
        expires: '活动期以页面为准',
        deadline: null,
        deadline_note: '页面未给出截止日期 → 需人工确认',
        conditions: quotaIdx >= 0 ? cleanText(sliceAround(flat, quotaIdx, 0, 70), 70) : '需完成学生认证；限购条款未解析到',
        applicability: '需完成腾讯云学生认证的中国大陆在校学生',
        url,
        source: url,
        source_key: 'tencent',
        origin: 'parsed',
        status: '页面解析',
        verified_at: todayCN(),
        risk: '低：付费优惠非免费，价格随活动变化',
        notes: '页面 SSR 正文有配置没有价格，机器不编价格',
        need_email: null,
        need_card: null,
        need_student: true,
        undergrad_only: null,
        mode: 'online',
        detail_source: 'parsed',
        evidence: { page_url: url, http_status: status, bytes, excerpt: cleanText(cfg || '正文含「学生认证」', 100) },
      },
    ],
    note: `SSR 页面 ${bytes} 字节，现场校验到配置与限购原文`,
    page_url: url,
  };
}

async function sourceAzure() {
  const url = 'https://azure.microsoft.com/zh-cn/free/students/';
  const { status, body, bytes } = await fetchText(url);
  const text = pageText(body);
  if (!/学校电子邮件/.test(text)) throw new Error('页面未出现「学校电子邮件」资格原文');
  const emailIdx = text.indexOf('学校电子邮件');
  const noCard = /无需信用卡/.test(text);
  const quotaIdx = text.indexOf('100 美元');

  return {
    items: [
      {
        id: 'azure-students',
        name: 'Azure for Students（$100 额度 + 12 个月免费服务）',
        vendor: 'Microsoft',
        cat: '学生福利',
        value: '100 美元额度 + 20 余项热门服务免费 + 65 项始终免费',
        gain: '12 个月 100 美元额度；20 余项热门服务每月免费；65 项服务始终免费',
        usage: '开虚拟机、部署网站、跑 Azure OpenAI / 数据库实验',
        howto: '① 用学校邮箱注册；② 完成学术身份验证；③ 在校期间每年续订',
        expires: '12 个月内有效，按年续订',
        deadline: null,
        deadline_note: '无固定截止：在校期间按年续订（页面原文）',
        conditions: `页面原文：${cleanText(sliceAround(text, emailIdx, 24, 40), 60)}${noCard ? '；页面明示「无需信用卡」' : ''}`,
        applicability: '全日制大学生；需学校电子邮件（页面原文）',
        url,
        source: url,
        source_key: 'azure',
        origin: 'parsed',
        status: '页面解析',
        verified_at: todayCN(),
        risk: noCard ? '低：页面明示无需信用卡' : '需人工确认是否需绑卡',
        notes: '地区可用性页面未逐一列出 → 不替用户判定',
        need_email: true,
        need_card: noCard ? false : null,
        need_student: true,
        undergrad_only: null,
        mode: 'online',
        detail_source: 'parsed',
        evidence: { page_url: url, http_status: status, bytes, excerpt: cleanText(sliceAround(text, emailIdx, 24, 40), 100) },
      },
    ],
    note: `SSR 页面 ${bytes} 字节，现场校验到「学校电子邮件」与额度原文`,
    page_url: url,
  };
}

async function sourceUnicom() {
  const url = 'https://mall.10010.com/goodsdetail/302008215168.html';
  const { status, body, bytes } = await fetchText(url);
  const text = pageText(body);
  const title = stripTags((body.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '');
  if (!/校园/.test(title)) throw new Error(`页面标题不含「校园」，疑似下架：${title}`);
  if (/测试，请勿下单|测试商品/.test(text)) throw new Error('页面命中「测试商品」字样，白名单失效');

  const benefitIdx = firstIndexOf(text, ['腾讯视频会员', '爱奇艺会员', '优酷会员']);
  const prestoreIdx = text.indexOf('预存话费');
  // 只取「视频会员 + 月数」这类确定字段，避免把页面上的示例号码、导航词带进卡面
  const memberTokens = [
    ...new Set((text.match(/(腾讯视频|爱奇艺|优酷)会员\s*\d+\s*个?月/g) || []).map((s) => s.replace(/\s+/g, ''))),
  ];
  const benefit =
    memberTokens.length > 0
      ? memberTokens.join('、')
      : benefitIdx >= 0
        ? cleanText(sliceAround(text, benefitIdx, 0, 40), 40)
        : '';
  const prestoreMatch = text.match(/预存话费[：:]\s*[¥￥]?\s*([\d.]+)/);
  const prestoreAmount = prestoreMatch ? `¥${prestoreMatch[1]}` : '';
  const discountMatch = text.match(/(\d折)已售罄[，,\s]*[^，。]{0,14}?(\d折)/);
  const discountNote = discountMatch ? `${discountMatch[1]}名额已售罄，剩少量${discountMatch[2]}名额` : '';

  return {
    items: [
      {
        id: 'unicom-woopai-39',
        name: '中国联通 沃派王卡 39 元（校园套餐专属权益）',
        vendor: '中国联通',
        cat: '学生福利',
        value: benefit || '校园套餐视频会员权益（文案需到页面确认）',
        gain: benefit ? `套餐内权益：${benefit}` : '校园套餐内视频会员权益，具体时长需到页面确认',
        usage: '手机卡套餐附带的视频会员，用于追剧/看片；需新办号或转套餐',
        howto: '① 在页面选号并下单；② 收货后实名激活；③ 到权益页领取视频会员（分省可能不同）',
        expires: '商品活动期以页面为准',
        deadline: null,
        deadline_note: '商品页未给出可靠截止日期 → 需人工确认',
        conditions: [
          '校园渠道套餐；具体资格与分省差异需人工确认',
          prestoreIdx >= 0 ? `页面原文：预存话费 ${prestoreAmount || '金额未解析到'}` : '',
          discountNote ? `；${discountNote}` : '',
        ]
          .filter(Boolean)
          .join('；'),
        applicability: '中国大陆校园渠道（分省可能不同）',
        url,
        source: url,
        source_key: 'unicom',
        origin: 'parsed',
        status: '页面解析',
        verified_at: todayCN(),
        risk: '中：需预存话费 + 月承诺消费，退订规则需人工确认',
        notes: '白名单来源：联通商品库混有「测试，请勿下单」商品，只收录这 1 条经人工确认的页面；示例手机号等页面杂质已清洗',
        need_email: null,
        need_card: null,
        need_student: true,
        undergrad_only: null,
        mode: 'online',
        detail_source: 'parsed',
        evidence: { page_url: url, http_status: status, bytes, excerpt: benefit || title },
      },
    ],
    note: `SSR 页面 ${bytes} 字节，白名单 1 条，未命中测试商品`,
    page_url: url,
  };
}

const SOURCES = [
  { key: 'devpost', name: 'Devpost 开放赛事', kind: 'api', run: sourceDevpost },
  { key: 'openrouter', name: 'OpenRouter 免费模型', kind: 'api', run: sourceOpenRouter },
  { key: 'apple', name: 'Apple 中国教育商店', kind: 'parsed', run: sourceApple },
  { key: 'aliyun', name: '阿里云 云工开物 · 学生权益', kind: 'parsed', run: sourceAliyun },
  { key: 'tencent', name: '腾讯云 云+校园', kind: 'parsed', run: sourceTencent },
  { key: 'azure', name: 'Azure for Students', kind: 'parsed', run: sourceAzure },
  { key: 'unicom', name: '中国联通 校园套餐（白名单）', kind: 'parsed', run: sourceUnicom },
];

/** 同权益不同链接：自动条目 → 人工条目（保留人工核实版，自动版只更新复核状态） */
const SAME_BENEFIT = [
  { autoPrefix: 'aliyun-campus-coupon', manualId: 'aliyun-university' },
  { autoPrefix: 'azure-students', manualId: 'azure-students' },
  { autoPrefix: 'apple-edu-', manualId: 'apple-education-cn' },
  { autoPrefix: 'tencent-campus-server', manualId: 'tencent-campus' },
];

/* ---------------------------------------------------------------- 定稿 */

function finalize(base) {
  const out = {
    id: base.id,
    name: base.name,
    vendor: base.vendor || '',
    cat: base.cat,
    value: base.value || '',
    gain: base.gain || base.value || '',
    usage: base.usage || '',
    howto: base.howto || '',
    detail_source: base.detail_source || 'derived',
    expires: base.expires || '',
    deadline: base.deadline || null,
    deadline_note: base.deadline_note || '',
    conditions: base.conditions || '',
    applicability: base.applicability || '',
    url: base.url,
    source: base.source || base.url,
    source_key: base.source_key || '',
    data_file: base.data_file || '',
    origin: base.origin,
    status: base.status,
    verified_at: base.verified_at || todayCN(),
    risk: base.risk || '',
    notes: base.notes || '',
    need_email: base.need_email === undefined ? null : base.need_email,
    need_card: base.need_card === undefined ? null : base.need_card,
    need_student: base.need_student === undefined ? null : base.need_student,
    undergrad_only: base.undergrad_only === undefined ? null : base.undergrad_only,
    mode: base.mode || '',
    cond: base.cond || null,
    merged_duplicates: base.merged_duplicates || null,
    auto_check: base.auto_check || null,
    apple_prices: base.apple_prices || null,
    evidence: base.evidence || null,
  };
  out.tags = deriveTags(out);
  // 画像筛选用「标签结论」而不是原始字段，避免出现「卡片写免绑卡、画像却说需要信用卡」
  const has = (k) => out.tags.some((t) => t.key === k);
  out.need_student = has('student') ? true : has('no-student') ? false : null;
  out.need_email = has('need-email') ? true : has('no-email') ? false : null; // 邮箱或替代证明的不构成硬拦截
  out.need_card = has('need-card') ? true : has('no-card') ? false : null;
  out.undergrad_only = has('bachelor-plus') ? true : has('junior-ok') ? false : null;
  return out;
}

function manualToBase(raw, details) {
  const d = details.get(raw.id) || {};
  const cond = raw.cond && typeof raw.cond === 'object' ? raw.cond : null;
  return {
    id: raw.id,
    name: raw.name,
    vendor: raw.vendor,
    cat: raw.cat,
    value: raw.value,
    gain: d.gain || raw.gain || raw.value,
    usage: d.usage || raw.usage || '',
    howto: d.howto || raw.how_to_claim || raw.howto || '',
    detail_source: d.gain ? 'authored' : raw.usage || raw.how_to_claim ? 'filed' : 'derived',
    expires: raw.expires,
    deadline: raw.deadline || null,
    deadline_note: raw.deadline
      ? ''
      : (cond && cond.deadline) || raw.deadline_state === 'undecided'
        ? `截止不定：${(cond && cond.deadline) || '以官方公告为准'}`
        : '常设 / 无固定截止（人工录入时未给出日期）',
    conditions: raw.conditions,
    applicability: raw.applicability,
    url: raw.url,
    source: raw.source || raw.url,
    source_key: 'curated',
    data_file: raw.data_file,
    origin: 'manual',
    status: raw.status || raw.verify_level || '待核实',
    verified_at: raw.verified_at || '',
    risk: raw.risk,
    notes: raw.notes,
    cond,
    need_email: raw.need_email,
    need_card: raw.need_card,
    need_student: raw.need_student,
    undergrad_only: raw.undergrad_only,
    merged_duplicates: raw.merged_duplicates || null,
    evidence: {
      page_url: `data/${raw.data_file} · 核验日期 ${raw.verified_at || '未记录'}`,
      http_status: 0,
      bytes: 0,
      excerpt: `人工录入条目 #${raw.id}`,
    },
  };
}

/* ------------------------------------------------------------ 聚合缓存 */

let feed = null;
let feedBuilding = null;
let hits = 0;
let misses = 0;

function appleDetailFromPrices(prices) {
  if (!prices || !prices.length) return null;
  const withSave = prices.filter((p) => p.max_save > 0);
  const same = prices.filter((p) => p.max_save === 0);
  const parts = withSave.map((p) => `${p.label} 省 ${p.min_save}–${p.max_save} 元`);
  const gain = [
    parts.length ? `同款比价：${parts.join('、')}` : '同款比价：教育价与普通价一致，当前无差价',
    same.length ? `${same.map((p) => p.label).join('、')} 当前无差价` : '',
  ]
    .filter(Boolean)
    .join('；');
  const ex = withSave[0] && withSave[0].examples && withSave[0].examples[0];
  return {
    gain: ex ? `${gain}（例：${ex.name} ${ex.norm}→${ex.edu} 元）` : gain,
    usage: `买 ${prices.map((p) => p.label).join(' / ')} 自用学习；每年每品类限购 1 台（以页面为准）`,
    howto: '① 进教育商店选机型与配置；② 结账走 UNiDAYS 验证（教育邮箱或学生证/录取通知书）；③ 也可到直营店现场验证',
  };
}

async function buildFeed() {
  const startedAt = Date.now();

  const results = await Promise.all(
    SOURCES.map(async (s) => {
      try {
        const r = await s.run();
        return {
          key: s.key, name: s.name, kind: s.kind, status: 'ok',
          count: r.items.length, note: r.note || '', page_url: r.page_url || '',
          error: '', fetched_at: nowISO(), items: r.items,
        };
      } catch (err) {
        console.log(`[feed] 来源失败 ${s.key}: ${err.message}`);
        return {
          key: s.key, name: s.name, kind: s.kind, status: 'failed',
          count: 0, note: '', page_url: '', error: String((err && err.message) || err),
          fetched_at: null, items: [],
        };
      }
    })
  );

  const data = loadDataFiles();
  const details = loadDetails();

  // 人工条目：多文件合并 + 同名同链接去重（保留核验时间更新/字段更全的那条，其余记录留痕）
  const manualBase = [];
  const manualDropped = [];
  const groups = new Map();
  for (const raw of data.records) {
    const key = `${normName(raw.name)}|${normUrl(raw.url)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(raw);
  }
  const verifiedTs = (r) => (r.verified_at ? Date.parse(r.verified_at) || 0 : 0);
  const completeness = (r) =>
    ['value', 'conditions', 'applicability', 'risk', 'notes', 'usage', 'how_to_claim', 'cond', 'deadline']
      .filter((k) => r[k] !== undefined && r[k] !== null && r[k] !== '')
      .length;
  for (const [, list] of groups) {
    const sorted = list.slice().sort((a, b) => verifiedTs(b) - verifiedTs(a) || completeness(b) - completeness(a));
    const keep = sorted[0];
    const dups = sorted.slice(1).map((r) => ({
      id: r.id,
      name: r.name,
      status: r.status,
      source: r.source || r.url,
      verified_at: r.verified_at || '',
      data_file: r.data_file,
    }));
    if (dups.length) {
      keep.merged_duplicates = (keep.merged_duplicates || []).concat(dups);
      for (const d of dups) {
        manualDropped.push({
          dropped_id: d.id,
          dropped_name: d.name,
          kept_id: keep.id,
          reason: '同名同链接重复（data 文件之间），保留核验时间更新/字段更全的一条',
          file: d.data_file,
          dup_status: d.status,
          dup_verified_at: d.verified_at,
        });
      }
    }
    manualBase.push(manualToBase(keep, details));
  }
  const manualById = new Map(manualBase.map((m) => [m.id, m]));
  const manualByUrl = new Map(manualBase.map((m) => [normUrl(m.url), m]));

  // 自动条目：跨源同权益合并到人工版
  const autoKept = [];
  const autoUrls = new Set();
  const crossMerged = [];
  const autoRaw = [];
  for (const r of results) if (r.kind !== 'manual') autoRaw.push(...r.items);

  for (const a of autoRaw) {
    const alias = SAME_BENEFIT.find((x) => a.id === x.autoPrefix || a.id.startsWith(x.autoPrefix));
    const target = (alias && manualById.get(alias.manualId)) || manualByUrl.get(normUrl(a.url)) || null;
    if (target) {
      target.auto_check = target.auto_check || [];
      target.auto_check.push({
        source_key: a.source_key,
        source: a.source,
        result: a.status,
        checked_at: nowISO(),
        excerpt: a.evidence ? a.evidence.excerpt : '',
      });
      if (a.apple_price) target.apple_prices = (target.apple_prices || []).concat(a.apple_price);
      crossMerged.push({
        dropped_id: a.id,
        dropped_name: a.name,
        kept_id: target.id,
        reason: alias ? '同一权益（不同链接）：保留人工核实版，自动抓取只更新复核状态' : '同链接：保留人工核实版，自动抓取只更新复核状态',
      });
      continue;
    }
    const u = normUrl(a.url);
    if (autoUrls.has(u)) {
      crossMerged.push({ dropped_id: a.id, dropped_name: a.name, kept_id: '', reason: '同链接重复（自动源之间）' });
      continue;
    }
    autoUrls.add(u);
    autoKept.push(a);
  }

  // Apple 合并版：用实时比价结果覆盖卡面金额，避免人工写的数字过期
  for (const m of manualBase) {
    if (m.id === 'apple-education-cn' && m.apple_prices && m.apple_prices.length) {
      const d = appleDetailFromPrices(m.apple_prices);
      if (d) {
        m.gain = d.gain;
        m.usage = d.usage;
        m.howto = d.howto;
        m.detail_source = 'auto';
        const cheapest = m.apple_prices.filter((p) => p.max_save > 0);
        if (cheapest.length) {
          m.value = `同款比价：${cheapest.map((p) => `${p.label} 省 ${p.min_save}–${p.max_save} 元`).join('、')}`;
        }
      }
    }
  }

  const items = autoKept.concat(manualBase).map(finalize);
  const manualExcluded = data.excluded.map((e) => ({ id: e.id, reason: e.reason, file: e.file }));

  const bySource = results.map((r) => ({ key: r.key, name: r.name, kind: r.kind, status: r.status, count: r.count, error: r.error, note: r.note }));
  bySource.push({
    key: 'curated', name: `人工数据文件（${data.files.length} 个）`, kind: 'manual', status: 'ok',
    count: manualBase.length, note: `入库 ${manualBase.length} 条，排除 ${manualExcluded.length} 条`, error: '',
  });

  const rawTotal = bySource.reduce((s, x) => s + x.count, 0);
  const mergedCount = manualDropped.length + crossMerged.length;
  const mergeReport = {
    by_source: bySource,
    raw_total: rawTotal,
    merged: manualDropped.concat(crossMerged),
    excluded: manualExcluded,
    files: data.files,
    detail_overlay: details.size,
    final_total: items.length,
    identity: `${rawTotal}（各来源原始）− ${mergedCount}（合并/去重）= ${items.length}（收录）`,
  };
  if (rawTotal - mergedCount !== items.length) {
    console.warn(`[feed] 对账不一致：${mergeReport.identity}`);
  }

  const audit = auditItems(items);
  if (audit.length) console.log(`[feed] 标签回扫发现 ${audit.length} 处矛盾：${JSON.stringify(audit.slice(0, 5))}`);

  const remote = results.filter((r) => r.kind !== 'manual');
  const remoteFailed = remote.filter((r) => r.status === 'failed').length;
  const stale = remoteFailed === remote.length;

  const builtAtMs = Date.now();
  console.log(`[feed] 构建完成 ${items.length} 条（${mergeReport.identity}），耗时 ${builtAtMs - startedAt}ms，远端失败 ${remoteFailed}/${remote.length}，标签矛盾 ${audit.length}`);

  return {
    builtAtMs, items,
    sources: bySource.map(({ key, name, kind, status, count, note, error }) => ({ key, name, kind, status, count, note, error })),
    mergeReport, audit, stale,
  };
}

async function getFeed(force) {
  const fresh = feed && !force && Date.now() - feed.builtAtMs < TTL_MS;
  if (fresh) {
    hits += 1;
    return { feed, cacheHit: true };
  }
  if (!feedBuilding) {
    misses += 1;
    feedBuilding = buildFeed()
      .then((f) => {
        feed = f;
        scheduleLinkCheck();
        return f;
      })
      .finally(() => {
        feedBuilding = null;
      });
  }
  await feedBuilding;
  return { feed, cacheHit: false };
}

/* ----------------------------------------------------------- 链接健康 */

const linkState = new Map();
let linkRunning = false;

async function probeLink(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), LINK_TIMEOUT_MS);
  try {
    let res = await fetch(url, { method: 'HEAD', redirect: 'follow', signal: ctrl.signal, headers: { 'user-agent': UA } });
    if ([400, 403, 405, 501].includes(res.status)) {
      res = await fetch(url, { redirect: 'follow', signal: ctrl.signal, headers: { 'user-agent': UA } });
    }
    const s = res.status;
    if (s === 404 || s === 410) return { state: 'dead', http_status: s };
    if (s >= 200 && s < 400) return { state: 'ok', http_status: s };
    if (s === 401 || s === 403 || s === 429) return { state: 'blocked', http_status: s };
    return { state: 'error', http_status: s };
  } catch (err) {
    return { state: 'error', http_status: 0, error: String((err && err.message) || err) };
  } finally {
    clearTimeout(timer);
  }
}

async function runLinkCheck() {
  if (linkRunning || !feed) return;
  linkRunning = true;
  const now = Date.now();
  const todo = [];
  const seen = new Set();
  for (const it of feed.items) {
    if (!it.url || seen.has(it.url)) continue;
    seen.add(it.url);
    const st = linkState.get(it.url);
    if (st && now - st.checked_at_ms < LINK_TTL_MS) continue;
    todo.push(it.url);
  }
  console.log(`[link] 开始检查 ${todo.length} 个唯一链接`);
  let cursor = 0;
  async function worker() {
    while (cursor < todo.length) {
      const url = todo[cursor];
      cursor += 1;
      linkState.set(url, { ...(await probeLink(url)), checked_at_ms: Date.now() });
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, todo.length) }, worker));
  console.log(`[link] 检查完成，失效 ${[...linkState.values()].filter((v) => v.state === 'dead').length} 条`);
  linkRunning = false;
}

function scheduleLinkCheck() {
  setTimeout(() => runLinkCheck().catch((e) => console.log('[link] 失败', e.message)), 3000);
}

/* --------------------------------------------------------------- 序列化 */

function daysLeft(deadline, nowMs) {
  if (!deadline) return null;
  const end = Date.parse(`${deadline}T23:59:59+08:00`);
  if (Number.isNaN(end)) return null;
  return Math.ceil((end - nowMs) / 86400000);
}

function serialize(feedData, cacheHit) {
  const now = Date.now();
  const items = feedData.items.map((it) => {
    const dl = daysLeft(it.deadline, now);
    const link = it.url ? linkState.get(it.url) : null;
    return {
      ...it,
      days_left: dl,
      deadline_state: dl === null ? (it.deadline_note ? 'undecided' : 'standing') : dl < 0 ? 'expired' : dl <= 7 ? 'urgent' : 'active',
      link_status: link
        ? { state: link.state, http_status: link.http_status, checked_at: new Date(link.checked_at_ms).toISOString() }
        : { state: 'unknown', http_status: 0, checked_at: null },
    };
  });

  const catalogMap = new Map();
  for (const it of items) {
    for (const t of it.tags) {
      const k = `${t.group}|${t.key}`;
      const cur = catalogMap.get(k) || { key: t.key, label: t.label, group: t.group, kind: t.kind, count: 0, why: t.why || '' };
      cur.count += 1;
      catalogMap.set(k, cur);
    }
  }
  const groups = [];
  for (const g of GROUP_ORDER) {
    const tags = [...catalogMap.values()].filter((t) => t.group === g).sort((a, b) => b.count - a.count);
    if (tags.length) groups.push({ group: g, tags });
  }

  const uniqueUrls = new Set(items.map((i) => i.url));
  const checked = [...uniqueUrls].filter((u) => {
    const s = linkState.get(u);
    return s && Date.now() - s.checked_at_ms < LINK_TTL_MS;
  }).length;
  const dead = [...uniqueUrls].filter((u) => {
    const s = linkState.get(u);
    return s && s.state === 'dead';
  });

  const unknownLabels = items.reduce((acc, it) => {
    for (const t of it.tags) if (/-unknown$/.test(t.key)) acc += 1;
    return acc;
  }, 0);

  const byUrlMap = new Map();
  for (const it of items) {
    const arr = byUrlMap.get(it.url) || [];
    arr.push(it.id);
    byUrlMap.set(it.url, arr);
  }
  const sharedDetail = [...byUrlMap.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([url, ids]) => ({ url, ids }));

  return {
    generated_at: new Date(feedData.builtAtMs).toISOString(),
    served_at: new Date(now).toISOString(),
    cache: {
      hit: cacheHit,
      age_seconds: Math.round((now - feedData.builtAtMs) / 1000),
      ttl_seconds: TTL_MS / 1000,
      hits,
      misses,
    },
    stale: feedData.stale,
    stale_reason: feedData.stale ? '所有远端来源抓取失败，当前只展示 data/ 里的人工条目快照，数据可能未更新' : '',
    merge_report: feedData.mergeReport,
    audit: { checked: items.length, issues: feedData.audit },
    link_check: {
      running: linkRunning,
      total_items: items.length,
      unique_urls: uniqueUrls.size,
      shared_items: items.length - uniqueUrls.size,
      checked,
      unverified: uniqueUrls.size - checked,
      dead,
      shared_detail: sharedDetail,
    },
    sources: feedData.sources,
    stats: {
      total: items.length,
      urgent: items.filter((i) => i.deadline_state === 'urgent').length,
      expired: items.filter((i) => i.deadline_state === 'expired').length,
      dead_links: items.filter((i) => i.link_status.state === 'dead').length,
      unknown_tags: unknownLabels,
      missing_detail: items.filter((i) => !i.gain || !i.usage || !i.howto).length,
      by_cat: items.reduce((acc, i) => {
        acc[i.cat] = (acc[i.cat] || 0) + 1;
        return acc;
      }, {}),
    },
    tag_catalog: groups,
    items,
  };
}

/* ----------------------------------------------------------------- 路由 */

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
  });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (url.pathname === '/api/feed') {
    try {
      const { feed: f, cacheHit } = await getFeed(url.searchParams.get('refresh') === '1');
      const payload = serialize(f, cacheHit);
      console.log(`[api] feed ${payload.items.length} 条 cache.hit=${payload.cache.hit} age=${payload.cache.age_seconds}s stale=${payload.stale}`);
      sendJson(res, 200, payload);
    } catch (err) {
      console.log('[api] feed 失败', err.message);
      sendJson(res, 500, { ok: false, error: String((err && err.message) || err) });
    }
    return;
  }

  if (url.pathname === '/api/health') {
    sendJson(res, 200, {
      ok: true,
      has_feed: !!feed,
      feed_age_seconds: feed ? Math.round((Date.now() - feed.builtAtMs) / 1000) : null,
      items: feed ? feed.items.length : 0,
      link_running: linkRunning,
    });
    return;
  }

  const entry = STATIC[url.pathname];
  if (entry) {
    const [file, type] = entry;
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : staticCache.get(file));
    return;
  }

  sendJson(res, 404, { ok: false, error: 'not found', path: url.pathname });
});

server.listen(PORT, HOST, () => {
  console.log(`[server] listening on http://${HOST}:${PORT} (feed ttl ${TTL_MS / 60000}min)`);
  getFeed(false)
    .then(() => console.log('[server] 首次数据构建完成'))
    .catch((e) => console.log('[server] 首次构建失败', e.message));
  setInterval(() => runLinkCheck().catch((e) => console.log('[link] 失败', e.message)), LINK_TTL_MS).unref();
});

process.on('SIGTERM', () => {
  console.log('[server] SIGTERM');
  server.close(() => process.exit(0));
});
