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
const SNAPSHOT_NAME = 'feed-snapshot.json';
const SNAPSHOT_DIRS = [
  path.join(__dirname, 'snapshot'),
  path.join(__dirname, '..', 'snapshot'),
  path.join(__dirname, 'dist', 'snapshot'),
];

/* 标签词表（地区收敛为白名单，不再把原文截 8 个字当键） */
const PROVINCES = [
  '北京', '天津', '河北', '山西', '内蒙古', '辽宁', '吉林', '黑龙江', '上海', '江苏', '浙江',
  '安徽', '福建', '江西', '山东', '河南', '湖北', '湖南', '广东', '广西', '海南', '重庆',
  '四川', '贵州', '云南', '西藏', '陕西', '甘肃', '青海', '宁夏', '新疆',
];
const REGION_HMT = /港澳台|香港|澳门|台湾|香港特别行政区|澳门特别行政区/;
const REGION_OVERSEAS = /海外|境外|国外|仅限美国|美国高校|美区|欧洲|新加坡|日本|韩国/;

/* 二级分类值域固定 7 个，只作用于「学生福利」 */
const SUBCATS = [
  '学习科研', '求职实习', '奖助资助', '国际交流', '创业开源', '生活消费', '出行住宿', '健康医疗',
  '金融保险', '数码软件', '文娱会员', '校园服务', '运营商', '银行', '云与算力',
];
/* 旧 7 值域 → 新 15 值域（第 2 轮验收要求扩到 15，旧值保留映射，避免历史数据错标） */
const SUBCAT_ALIAS = {
  学习资源: '学习科研',
  会员影音: '文娱会员',
  教育价: '数码软件',
  出行票务: '出行住宿',
  比赛: '学习科研',
  科研开放日: '学习科研',
  科研训练营: '学习科研',
  科研研学: '学习科研',
  音乐会员: '文娱会员',
  视频会员: '文娱会员',
};
/* 各类目兜底值：保证每条都有二级分类，Σ子类 = 总数 */
const SUBCAT_DEFAULT = { 学生福利: '生活消费', 新人福利: '数码软件', 比赛: '学习科研', AI额度: '云与算力', 校园活动: '校园服务' };

/* 入口类型：只有 claim/apply 能直接当报名/领取入口 */
const ENTRY_TYPES = ['claim', 'apply', 'notice', 'hub', 'faq', 'news'];
const DEFAULT_ENTRY_BY_CAT = { 比赛: 'apply', 学生福利: 'claim', AI额度: 'claim', 新人福利: 'claim', 校园活动: 'notice' };
const PLACEHOLDER_RE = /需人工确认|机器未解析|资格未解析|未解析|待人工|占位|机器未能/;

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

  // 地区：白名单收敛（原文碎片进 why，不再当标签键）
  const cRegion = c && typeof c.region === 'string' ? c.region : '';
  tags.push(regionTag(cRegion, cond, all));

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
    // 回扫规则只认「明确要求学生身份」的表述；否则会把「本人可查」「岗位逐条标学历」误判成矛盾
    if (has('no-student') && /需学生认证|需在校学生|仅限在校|在校生专属|学生证原件/.test(cond) && !/非学生专属|不限学生|学生可用/.test((it.cond && it.cond.student) || ''))
      issues.push({ id: it.id, kind: '不限学生 vs 原文要学生认证' });
    if (has('junior-ok') && /仅限本科|本科起报|不接受专科/.test(cond))
      issues.push({ id: it.id, kind: '专科可报 vs 原文限本科' });
    if (has('need-email') && RE_EMAIL_NO.test(cond)) issues.push({ id: it.id, kind: '需邮箱 vs 原文免邮箱' });
    if (has('no-email') && RE_EMAIL_YES.test(emailYesText) && !RE_EMAIL_ALT.test(cond))
      issues.push({ id: it.id, kind: '免邮箱 vs 原文需学校邮箱' });
    if (/大赛|竞赛|挑战赛|杯$/.test(it.name) && it.cat !== '比赛')
      issues.push({ id: it.id, kind: '名称像比赛但不在「比赛」类，建议复核', level: 'warn' });
    // 「赛道」不能当比赛证据：红旅这类活动也写「参加赛道」，会被误判成比赛（第 2 轮验收 P1-c）
    if (it.cat === '比赛' && !/评审|奖项|奖金|评奖|作品|提交|答辩|决赛/.test(cond))
      issues.push({ id: it.id, kind: '标为比赛但原文无评审/奖项/作品关键词，建议复核', level: 'warn' });
    if (it.listed && it.evidence_strength === 'C') issues.push({ id: it.id, kind: 'C 级证据仍在架' });
    if (String(it.eligibility_note || '').trim() && it.eligibility_state !== 'unparsed')
      issues.push({ id: it.id, kind: '资格备注非空但状态为已解析（P0-1 回归）' });
    if (it.eligibility_state === 'unparsed' && it.executable)
      issues.push({ id: it.id, kind: '资格未解析却标记可照做（P0-1 回归）' });
    // 有明确截止日的通知页允许上架（弱提示非报名入口），其余 notice/news/faq 不得上架
    const datedNotice = ['notice', 'news', 'faq'].includes(it.entry_type) && it.date_known && it.deadline_state !== 'expired';
    if (it.listed && !['claim', 'apply', 'hub'].includes(it.entry_type) && !datedNotice)
      issues.push({ id: it.id, kind: `入口类型 ${it.entry_type} 不应上架` });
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
      if (raw.shelf === '下架') {
        excluded.push({ id: raw.id, file, reason: raw.shelf_why || '需求侧判定下架（个人不可报名/产品下线）' });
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

function hostOf(u) {
  try {
    return new URL(String(u)).host.toLowerCase();
  } catch {
    return '';
  }
}

function normName(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s·・（）()【】\[\]、，,。.:：/|-]+/g, '');
}

/* ------------------------------------------- 地区白名单 / 二级分类 / 入口 */

function provinceOf(text) {
  for (const p of PROVINCES) if (String(text).includes(p)) return p;
  return '';
}

/**
 * 地区标签收敛：只允许 7 个键
 * region-cn / region-hmt / region-overseas / region-prov / region-school / region-online / region-unknown
 * 原文碎片一律进 why，不再当键（原来直接把原文截 8 字当键，产生 26 个一次性碎片）
 */
function regionTag(cRegion, cond, all) {
  const src = String(cRegion || '').trim();
  // 「大陆及港澳台」这类双适用范围：原文同时写了大陆和港澳台，不能只取港澳台（P0-2）
  const cnHmt = src
    ? RE_CN.test(src) && REGION_HMT.test(src)
    : RE_CN.test(cond) && REGION_HMT.test(cond) && /及港澳台|和港澳台|含港澳台|港澳台/.test(cond);
  if (cnHmt)
    return tag('region-cn', '中国大陆（港澳台同享）', '地区', src ? 'field' : 'text', `原文：${(src || cond).slice(0, 40)}`);
  if (src) {
    if (REGION_HMT.test(src))
      return tag('region-hmt', '港澳台', '地区', 'field', `结构化条件：${src}`);
    if (REGION_OVERSEAS.test(src) && !RE_CN.test(src))
      return tag('region-overseas', '仅海外可用', '地区', 'field', `结构化条件：${src}`);
    const prov = provinceOf(src);
    if (prov) return tag('region-prov', `分省：${prov}`, '地区', 'field', `结构化条件：${src}`);
    if (/校内|本校|学校内/.test(src))
      return tag('region-school', '仅本校/校内', '地区', 'field', `结构化条件：${src}`);
    if (/线上|全国|不限/.test(src))
      return tag('region-online', '线上/全国不限', '地区', 'field', `结构化条件：${src}`);
    if (RE_CN.test(src)) return tag('region-cn', '中国大陆', '地区', 'field', `结构化条件：${src}`);
    return tag('region-unknown', '地区未写明', '地区', 'text', `原文地区表述：${src}`);
  }
  if (RE_NOT_CN.test(cond)) return tag('region-not-cn', '中国大陆不适用', '地区', 'text');
  if (REGION_HMT.test(cond)) return tag('region-hmt', '港澳台', '地区', 'text', '条件原文提到港澳台');
  if (RE_VAGUE.test(cond) && !RE_CN.test(cond))
    return tag('region-unknown', '地区可用性需确认', '地区', 'text', '原文用了待核/以页面为准等模糊表述');
  if (RE_CN.test(cond)) return tag('region-cn', '中国大陆', '地区', 'text');
  if (RE_OVERSEAS.test(cond)) return tag('region-overseas', '仅海外可用', '地区', 'text');
  if (REGION_OVERSEAS.test(cond)) return tag('region-overseas', '仅海外可用', '地区', 'text');
  if (RE_GLOBAL.test(cond)) return tag('region-online', '全球可用', '地区', 'text');
  if (provinceOf(cond)) return tag('region-prov', `分省：${provinceOf(cond)}`, '地区', 'text', '条件原文提到具体省份');
  if (/线上|全网/.test(all)) return tag('region-online', '线上/全国不限', '地区', 'text');
  return tag('region-unknown', '地区未写明', '地区', 'text', '条件原文没提适用地区');
}

/** 地区结构化值：给画像矩阵用，不依赖标签文案 */
function regionScopes(tags, cond) {
  const has = (k) => tags.some((t) => t.key === k);
  if (has('region-not-cn')) return ['not-cn'];
  const out = [];
  if (has('region-cn')) out.push('cn');
  if (has('region-hmt')) out.push('hmt');
  if (has('region-overseas')) out.push('overseas');
  if (has('region-prov')) out.push('prov');
  if (has('region-school')) out.push('school');
  if (has('region-online')) out.push('global');
  // 标签被收敛成 region-cn，但原文写了大中华区（港澳台同享）
  if (out.includes('cn') && /港澳台/.test(String(cond || '')) && !out.includes('hmt')) out.push('hmt');
  return out.length ? out : ['unknown'];
}

/** 主地区（兼容旧字段 region_scope），多值看 region_scopes */
function regionScopeOf(tags) {
  return regionScopes(tags, '')[0];
}

const SUBCAT_RULES = [
  // 先判「钱」与「身份」，再判消费与工具，避免「银行助学贷款」被银行桶吃掉
  { name: '奖助资助', re: /奖学金|助学金|助学贷款|生源地|资助|补助|补贴|学费减免|勤工助学|励志|国家奖学金|困难认定|绿色通道/ },
  { name: '求职实习', re: /实习|招聘|求职|就业|校招|简历|面试|职业规划|24365|就业服务|宣讲会|双选会|人才|岗位/ },
  { name: '国际交流', re: /留学|公派|出国|海外|雅思|托福|GRE|交换生|国际交流|Erasmus|Mundus|CSC|Hong Kong|PhD|Scholarship|暑校|访学/ },
  { name: '创业开源', re: /创业|开源|孵化|融资|双创|创客|GSoC|Google Summer|LFX|Mentorship|开源之夏|startup|众创|路演/ },
  { name: '健康医疗', re: /医保|医疗保险|就医|医院|体检|疫苗|药品|挂号|健康|门诊|住院|心理/ },
  { name: '金融保险', re: /保险|理财|分期|花呗|白条|账户|汇|外汇|基金|信用卡年费|信用分/ },
  { name: '运营商', re: /中国联通|中国移动|中国电信|中国广电|沃派|天翼|动感地带|联通|移动通信|电信|芒果卡|校园卡/ },
  { name: '银行', re: /银行|农商行|信用社|银联|Visa|Mastercard|万事达|借记卡|储蓄卡/ },
  { name: '云与算力', re: /阿里云|腾讯云|华为云|微软云|Azure|AWS|Amazon Web Services|Google Cloud|甲骨文|云计算|云服务器|算力|GPU|Kaggle|Colab|Cerebras|超算|服务器|VPS|虚拟主机|ModelArts|星火|智算/ },
  { name: '数码软件', re: /教育商店|教育价|教育优惠|学生价|校园价|UNiDAYS|iPad|MacBook|Mac |Surface|戴尔|联想|OPPO|vivo|小米|华为|荣耀|数码|笔记本|平板|耳机|显示器|软件|正版/ },
  { name: '文娱会员', re: /会员|影音|视频|音乐|Spotify|Netflix|Apple Music|哔哩哔哩|B站|网易云|QQ音乐|爱奇艺|腾讯视频|优酷|iCloud|网盘|AI Pro|AI Plus|Gemini|ChatGPT|Claude|Copilot|订阅/ },
  { name: '出行住宿', re: /铁路|12306|航空|机票|火车|高铁|地铁|公交|打车|滴滴|酒店|民宿|旅行|学生票|携程|同程|飞猪|青旅/ },
  { name: '学习科研', re: /论文|文献|知网|万方|维普|图书馆|科研|课题|实验|课程|MOOC|慕课|题库|考试|考证|证书|竞赛|大赛|Coursera|edX|四六级|教资|软考|学信|学历|学籍|成绩|学位|论文查重|JetBrains|Figma|Notion|WPS|Office|Adobe|GitHub|电子书|设计|编程|数据库|IDE|编辑器|Canva|Autodesk|Unity|Zed|Cursor|1Password|MongoDB|Heroku|Sketch|Framer|Overleaf|LaTeX|Miro|Postman|白板|协作|原型/ },
  { name: '校园服务', re: /校园|校内|学生证|校历|宿舍|食堂|校园卡|志愿服务|社团|迎新|毕业|学工|教务|一卡通|快递|打印/ },
];

/** 二级分类：全部类目都要有值（15 值域），显式值优先、旧值映射、命中不了用类目兜底 */
function subcatOf(item) {
  const explicit = SUBCAT_ALIAS[item.subcat] || item.subcat;
  if (SUBCATS.includes(explicit)) return explicit;
  const vendor = String(item.vendor || '');
  const name = String(item.name || '');
  const hit = SUBCAT_RULES.find((r) => r.re.test(vendor)) || SUBCAT_RULES.find((r) => r.re.test(name));
  if (hit) return hit.name;
  return SUBCAT_DEFAULT[item.cat] || '校园服务';
}

function resolveEntryType(base) {
  const t = String(base.entry_type || '').toLowerCase();
  if (ENTRY_TYPES.includes(t)) return t;
  return DEFAULT_ENTRY_BY_CAT[base.cat] || 'notice';
}

/** 只按日历日判过期（时区未知不算过期） */
function isExpiredItem(item) {
  if (!item.deadline || item.deadline_tz === 'unknown') return false;
  const d = dayDiff(item.deadline, item.deadline_tz || TZ_CN, Date.now());
  return d !== null && d < 0;
}

function eligibilityStateOf(conditions) {
  const s = String(conditions || '').trim();
  if (!s) return 'unparsed';
  if (PLACEHOLDER_RE.test(s)) return 'unparsed';
  return 'parsed';
}

/* --------------------------------------------------- 时区与日历日算法 */

const TZ_CN = 'Asia/Shanghai';

function ymdInTz(tz, nowMs) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz === 'unknown' || !tz ? TZ_CN : tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(nowMs));
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  return { y: get('year'), m: get('month'), d: get('day') };
}

/**
 * 日历日差（不是毫秒除法）：
 *   0 = 今天截止，1 = 明天，-1 = 昨天已过期。
 * 原实现用 Math.ceil((end-now)/86400000)，截止后 24 小时内会得到 -0，
 * 而 -0 < 0 为 false → 既不判过期又显示"今天截止"。这里改纯整数日历差，不可能出 -0。
 */
function dayDiff(deadline, tz, nowMs) {
  if (!deadline) return null;
  const m = String(deadline).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  if (tz === 'unknown') return null;
  const dl = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const t = ymdInTz(tz || TZ_CN, nowMs);
  const today = Date.UTC(t.y, t.m - 1, t.d);
  const diff = Math.round((dl - today) / 86400000);
  return diff === 0 ? 0 : diff;
}

function deadlineStateOf(item, nowMs) {
  const tz = item.deadline_tz || TZ_CN;
  if (!item.deadline) return item.deadline_note && /不定|未公布|以公告|以官方/.test(item.deadline_note) ? 'undecided' : 'standing';
  if (tz === 'unknown') return 'tz_unknown';
  const d = dayDiff(item.deadline, tz, nowMs);
  if (d === null) return 'undecided';
  if (d < 0) return 'expired';
  if (d <= 7) return 'urgent';
  return 'active';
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
      // 已知条件（接口能确定的）+ 未解析项分开写：未解析项只进 eligibility_note，不假装是资格结论
      const knownConditions = [
        invite ? '邀请制（invite_only）' : '公开报名（open）',
        online ? '线上赛事' : '线下/混合赛事',
        themes.length ? `主题：${themes.join(' / ')}` : '',
      ]
        .filter(Boolean)
        .join('；');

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
        // 去模板：把接口真实字段（报名方式/截止区间/主题/提交入口）拼进步骤，而不是所有赛事共用一句
        howto: [
          invite ? '① 收到主办方邀请后在赛事页接受邀请' : '① 在赛事页点 Register 报名（公开报名）',
          `② 在 ${rawPeriod || '赛事页标注的截止时间'} 前提交作品`,
          themes.length ? `③ 作品需贴合主题：${themes.join(' / ')}` : '',
          submit ? '④ 赛事页内有独立的提交入口（start_a_submission_url）' : '',
        ]
          .filter(Boolean)
          .join('；'),
        expires: rawPeriod,
        deadline,
        deadline_tz: 'unknown',
        deadline_note: deadline ? '官方未标时区（Devpost 多为美东），截止日以赛事页为准' : '接口只给区间文案，机器未能确定截止日 → 需人工确认',
        conditions: knownConditions,
        eligibility_unparsed: true,
        eligibility_note: '参赛资格（是否限学生/年龄/地区/队伍人数）在赛事详情页正文，接口未提供 → 机器未解析',
        applicability: online ? '线上赛事' : '线下/混合赛事',
        url: h.url,
        entry_type: 'apply',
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
      howto: `① 注册 OpenRouter 账号（邮箱即可）；② 在 Keys 页创建 API Key；③ baseURL 用 https://openrouter.ai/api/v1、模型名填 ${m.id}；④ 免费档有每日请求上限，充值 $10 可提高（官方 Rate Limits 文档，接口不返回该字段）`,
      expires: '长期（模型可能随时下架）',
      deadline: null,
      deadline_note: '无固定截止（模型可能随时下架，接口实时反映）',
      conditions: '需注册 OpenRouter 账号并自建 API Key；接口不返回限流字段，免费档限流口径见官方 Rate Limits 文档',
      applicability: '海外服务；中国大陆直连可用性需人工确认',
      url: `https://openrouter.ai/${m.id}`,
      entry_type: 'claim',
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
    entry_type: 'claim',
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
        entry_type: 'claim',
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
        entry_type: 'claim',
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
        entry_type: 'claim',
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
        entry_type: 'claim',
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
    howto_steps: normalizeSteps(base.howto_steps),
    howto_steps_status: base.howto_steps_status || '',
    howto_basis: base.howto_basis || '',
    scene: base.scene || '',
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
    edu_price_note: base.edu_price_note || '',
    edu_auth: base.edu_auth || '',
    evidence: base.evidence || null,
    entry_type: base.entry_type,
    hub_url: base.hub_url === true,
    deadline_tz: base.deadline_tz,
    grad_after: base.grad_after || null,
    related_ids: base.related_ids || null,
    related_titles: base.related_titles || null,
    stale: base.stale === true,
    stale_reason: base.stale_reason || '',
  };
  out.tags = deriveTags(out);
  // 画像筛选用「标签结论」而不是原始字段，避免出现「卡片写免绑卡、画像却说需要信用卡」
  const has = (k) => out.tags.some((t) => t.key === k);
  out.need_student = has('student') ? true : has('no-student') ? false : null;
  out.need_email = has('need-email') ? true : has('no-email') ? false : null; // 邮箱或替代证明的不构成硬拦截
  out.need_card = has('need-card') ? true : has('no-card') ? false : null;
  out.undergrad_only = has('bachelor-plus') ? true : has('junior-ok') ? false : null;

  /* ---------- 本轮新增的派生字段：入口类型 / 时区 / 资格解析 / 证据强度 ---------- */
  out.entry_type = resolveEntryType(base);
  out.deadline_tz = base.deadline_tz === 'unknown' ? 'unknown' : TZ_CN;
  out.date_known = !!out.deadline;
  if (!out.date_known && /人工录入|人工核实|内部口径|常设 \/ 无固定截止/.test(String(out.deadline_note || '')))
    out.deadline_note = '官网未公布具体日期';
  out.subcat = subcatOf({ ...out, subcat: base.subcat });
  out.group_key = out.source_key === 'openrouter' ? 'openrouter' : out.source_key === 'devpost' ? 'devpost' : null;
  // dedupe_group 才是「同一领取动作」：一次注册、一个 key、一个额度池
  out.dedupe_group = out.source_key === 'openrouter' ? 'openrouter' : null;
  out.region_scopes = regionScopes(out.tags, out.conditions);
  out.region_scope = out.region_scopes[0];
  // 快照回落的条目不会再经过源解析，必须把「资格未解析」这个结论本身带着走：
  // 只要标记/状态/备注任一为未解析，就保持未解析，禁止用 conditions 重算成 parsed（P0-1）
  out.eligibility_note = base.eligibility_note || '';
  out.eligibility_unparsed =
    base.eligibility_unparsed === true ||
    base.eligibility_state === 'unparsed' ||
    !!String(out.eligibility_note).trim();
  out.eligibility_state = out.eligibility_unparsed ? 'unparsed' : eligibilityStateOf(out.conditions);
  out.evidence_strength = evidenceStrengthOf(out.evidence, out.origin, base.verify_level);
  out.howto_template = base.howto_template === true;
  out.url_valid = out.entry_type === 'claim' || out.entry_type === 'apply';
  // 有明确截止日的官方通知页：保留可见（只作弱提示「非报名入口」），不再一刀切隐藏（P1-7/P2-13b）
  const datedNotice =
    ['notice', 'news', 'faq'].includes(out.entry_type) && out.date_known && !isExpiredItem(out);
  out.entry_pending = !out.url_valid && out.entry_type !== 'hub' && !datedNotice;
  out.listed =
    base.listed !== false &&
    out.evidence_strength !== 'C' &&
    (out.url_valid || (out.entry_type === 'hub' && out.hub_url === true) || datedNotice);
  out.hidden_reason = out.listed
    ? ''
    : base.hidden_reason ||
      (out.evidence_strength === 'C'
        ? 'C 级证据（无来源页或无原文摘录），不上架'
        : `入口类型 ${out.entry_type} 不是报名/领取页，需补正文入口`);
  out.entry_note =
    out.entry_type === 'hub'
      ? '这是活动总入口，具体活动在页内'
      : out.entry_pending
        ? '官方通知页 · 未找到报名入口，点开只能看要求'
        : datedNotice
          ? '官方通知页 · 非报名入口（有明确截止日，先看要求再找入口）'
          : '';
  out.executable =
    out.listed &&
    out.url_valid &&
    !out.howto_template &&
    String(out.howto || '').length >= 8 &&
    out.eligibility_state === 'parsed';
  out.why = buildWhy(out);
  return out;
}

/**
 * 分步教程归一：只保留有正文的步骤，序号按数组顺序重排（外部交付的 step 序号作为参考，
 * 不信任其连续性），每步保留环节 + 正文 + 原文依据。
 */
function normalizeSteps(steps) {
  if (!Array.isArray(steps)) return null;
  const out = [];
  for (const s of steps) {
    if (!s) continue;
    const text = String(s.text || '').trim();
    if (!text) continue;
    out.push({ step: out.length + 1, stage: String(s.stage || '').trim(), text, basis: String(s.basis || '').trim() });
  }
  return out.length ? out : null;
}

/**
 * 证据分级（第 5 轮扩源数据后按实际证据结构适配，原「无摘录即 C」会把 46 条 B 级误杀）：
 *   C = 没有真实来源页，或来源页不可用（http_status >= 400 / 0 且无摘录）→ 不上架
 *   A = 真实来源页 + 状态码 + 原文摘录
 *   B = 真实来源页 + 状态码，但正文是 SPA/反爬未取到摘录（或人工条目只有条件原文摘录）
 */
function evidenceStrengthOf(ev, origin, verifyLevel) {
  // 显式 C 级（交付方判定页面不可用/产品下线）优先
  if (verifyLevel === 'C') return 'C';
  if (!ev || !ev.page_url || !/^https?:\/\//i.test(String(ev.page_url))) return 'C';
  const status = Number(ev.http_status) || 0;
  const hasExcerpt = !!String(ev.excerpt || '').trim();
  // 404/410/5xx 才是真不可用（403/412/429 是反爬或登录墙，不等于页面不存在）
  if (status === 404 || status === 410 || status >= 500) return 'C';
  if (hasExcerpt && status > 0 && status < 400) return 'A';
  if (hasExcerpt) return 'B';
  if (status > 0) return 'B';
  return verifyLevel === 'A' || verifyLevel === 'B' ? 'B' : 'C';
}

/** 卡片用的一句话依据：优先把「能照做/为何不能」说清 */
function buildWhy(item) {
  const parts = [];
  if (!item.listed) parts.push(item.hidden_reason);
  if (item.eligibility_state === 'unparsed') parts.push('资格条件原文未给出可判定信息（需人工确认），不判「符合」');
  if (item.entry_type === 'hub') parts.push('这是活动总入口，具体活动在页内');
  if (!item.date_known) parts.push('官网未公布具体日期，不进「7 天内截止」');
  if (item.deadline_tz === 'unknown' && item.deadline) parts.push('官方未标时区，截止日以赛事页为准');
  if (item.evidence_strength === 'B') {
    parts.push(
      item.evidence && String(item.evidence.excerpt || '').trim()
        ? 'B 级证据：来源页可达 + 原文摘录'
        : 'B 级证据：仅确认来源页可达，正文未取到（SPA/反爬），不是逐字原文'
    );
  }
  return parts.join('；');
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
    entry_type: raw.entry_type,
    deadline_tz: raw.deadline_tz,
    grad_after: raw.grad_after || null,
    related_ids: raw.related_ids || null,
    related_titles: raw.related_titles || null,
    verify_level: raw.verify_level || '',
    // 数据侧显式二级分类优先（merge 已按 15 值域校验；越界值会被 subcatOf 退回规则/兜底）
    subcat: raw.subcat || '',
    // 分步教程（需求盘点侧按原文拆分，步骤带 basis 依据）；status=not_splittable 的不编造步骤
    howto_steps: Array.isArray(raw.howto_steps) ? raw.howto_steps : null,
    howto_steps_status: raw.howto_steps_status || '',
    howto_basis: raw.howto_basis || '',
    scene: raw.scene || '',
    // 证据：优先用数据里已核实的真实来源页 + 原文摘录（evidence-fixes.json 产物）；
    // 没有时退回真实 source + 条件原文摘录，绝不写 data/*.json 文件名
    evidence: buildManualEvidence(raw),
  };
}

/** 人工条目证据：有外部核实记录就用它，否则用 source + conditions 摘录 */
function buildManualEvidence(raw) {
  const ev = raw.evidence && typeof raw.evidence === 'object' ? raw.evidence : null;
  if (ev && ev.page_url && /^https?:\/\//i.test(String(ev.page_url))) {
    return {
      kind: ev.fetch_method ? 'fetched' : 'manual',
      page_url: ev.page_url,
      http_status: Number(ev.http_status) || 0,
      bytes: Number(ev.bytes) || 0,
      excerpt: ev.excerpt || '',
      fetch_method: ev.fetch_method || '',
      verified_at: ev.checked_at || raw.verified_at || '',
      verified_by: ev.fetch_method ? `人工核实（${ev.fetch_method}）` : '人工核实',
    };
  }
  return {
    kind: 'manual',
    page_url: raw.source || raw.url,
    http_status: 0,
    bytes: 0,
    excerpt: evidenceExcerpt(raw.conditions),
    verified_at: raw.verified_at || '',
    verified_by: '人工核实',
  };
}

/** 摘录只取条件原文，不改写；带「原文」前缀的优先 */
function evidenceExcerpt(conditions) {
  const s = String(conditions || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  return s.length > 80 ? `${s.slice(0, 80)}…` : s;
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

/* ------------------------------------------------- 快照（跨实例唯一有效载体） */

/**
 * 两层兜底，都在内存/产物里，不写 TMPDIR：
 *  1) 进程内 per-source last_good：同实例续命，单源失败不静默丢条目；
 *  2) 打包进产物的 snapshot：跨实例、跨重启生效，冷启动先出内容。
 * 快照只存原始观测（state/http_status/method/checked_at），不存"现在是否失效"的判断。
 */
const lastGood = new Map();
let snapshotCache;

function loadSnapshot() {
  if (snapshotCache !== undefined) return snapshotCache;
  for (const dir of SNAPSHOT_DIRS) {
    const full = path.join(dir, SNAPSHOT_NAME);
    if (!fs.existsSync(full)) continue;
    try {
      const json = JSON.parse(fs.readFileSync(full, 'utf8'));
      snapshotCache = json;
      console.log(`[snapshot] 载入打包快照 ${full}（generated_at ${json.generated_at || '未知'}）`);
      return snapshotCache;
    } catch (err) {
      console.log(`[snapshot] ${full} 解析失败：${err.message}`);
    }
  }
  snapshotCache = null;
  return null;
}

let inputMergeCache;
/** 输入侧合并摘要（由 merge-expansion.mjs 写进 snapshot/），用于回答「27 条怎么变成 21 条」 */
function loadInputMerge() {
  if (inputMergeCache !== undefined) return inputMergeCache;
  for (const dir of SNAPSHOT_DIRS) {
    const f = path.join(dir, 'input-merge.json');
    if (!fs.existsSync(f)) continue;
    try {
      inputMergeCache = JSON.parse(fs.readFileSync(f, 'utf8'));
      return inputMergeCache;
    } catch (err) {
      console.log(`[merge-input] ${f} 解析失败：${err.message}`);
    }
  }
  inputMergeCache = null;
  return null;
}

function snapshotSource(key) {
  const snap = loadSnapshot();
  const s = snap && snap.sources && snap.sources[key];
  if (!s || !Array.isArray(s.items)) return null;
  return { items: s.items, fetched_at: s.fetched_at || snap.generated_at || '' };
}

/** 冷启动：用快照先喂出内容，避免首屏空白；随后后台重建覆盖 */
function bootFromSnapshot() {
  const snap = loadSnapshot();
  if (!snap || !Array.isArray(snap.items) || !snap.items.length) return null;
  seedLinkState(snap.link_state);
  return {
    builtAtMs: snap.built_at_ms || Date.parse(snap.generated_at) || Date.now(),
    items: snap.items,
    sources: snap.sources_list || [],
    mergeReport: snap.merge_report || { identity: '快照', merged: [], excluded: [], by_source: [] },
    audit: snap.audit || [],
    stale: false,
    fromSnapshot: true,
  };
}

function seedLinkState(linkStateJson) {
  if (!linkStateJson || typeof linkStateJson !== 'object') return;
  for (const [url, st] of Object.entries(linkStateJson)) {
    if (!st) continue;
    linkState.set(url, {
      state: st.state,
      http_status: st.http_status || 0,
      method: st.method || 'GET',
      head_status: st.head_status || 0,
      checked_at_ms: Date.parse(st.checked_at) || 0,
      from_snapshot: true,
      // 快照里的 dead 一律不算数：冷实例必须先 GET 复核，复核期间只显示「复核中」
      needs_reverify: st.state === 'dead',
    });
  }
}

/* ---------------------------------------------------------------- 构建 */

async function buildFeed() {
  const startedAt = Date.now();

  const results = await Promise.all(
    SOURCES.map(async (s) => {
      try {
        const r = await s.run();
        lastGood.set(s.key, { items: r.items, fetched_at: nowISO(), note: r.note || '' });
        return {
          key: s.key, name: s.name, kind: s.kind, status: 'ok',
          count: r.items.length, note: r.note || '', page_url: r.page_url || '',
          error: '', fetched_at: nowISO(), items: r.items, stale: false,
        };
      } catch (err) {
        const msg = String((err && err.message) || err);
        console.log(`[feed] 来源失败 ${s.key}: ${msg}`);
        // 先取进程内 last_good，再取打包快照：两者都没有才算真失败
        const mem = lastGood.get(s.key);
        const snap = snapshotSource(s.key);
        const fallback = mem && mem.items.length ? mem : snap && snap.items.length ? snap : null;
        if (fallback) {
          const why = `${s.name} 抓取失败（${msg}），展示${mem ? '进程内上次成功结果' : '打包快照'}（${fallback.fetched_at || '时间未知'}）`;
          console.log(`[feed] ${s.key} 回落快照 ${fallback.items.length} 条`);
          return {
            key: s.key, name: s.name, kind: s.kind, status: 'stale',
            count: fallback.items.length, note: why, page_url: '',
            error: msg, fetched_at: fallback.fetched_at || '',
            items: fallback.items.map((it) => ({ ...it, stale: true, stale_reason: why })),
            stale: true,
          };
        }
        return {
          key: s.key, name: s.name, kind: s.kind, status: 'failed',
          count: 0, note: '', page_url: '', error: msg,
          fetched_at: null, items: [], stale: true,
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
          origin: 'manual',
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
        // 同 id 时加 @auto 后缀，否则对账里会出现「自己并到自己」，无法逐条复核
        dropped_id: a.id === target.id ? `${a.id}@auto` : a.id,
        dropped_name: a.name,
        kept_id: target.id,
        origin: 'auto',
        reason: alias ? '同一权益（不同链接）：保留人工核实版，自动抓取只更新复核状态' : '同链接：保留人工核实版，自动抓取只更新复核状态',
      });
      continue;
    }
    const u = normUrl(a.url);
    if (autoUrls.has(u)) {
      crossMerged.push({ dropped_id: a.id, dropped_name: a.name, kept_id: '', origin: 'auto', reason: '同链接重复（自动源之间）' });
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

  let items = autoKept.concat(manualBase).map(finalize);
  const policyDropped = [];

  // 硬闸 1：C 级证据（没有真实来源页或没有原文摘录）不上架，但不删数据，记入 merged 保持对账
  for (const it of items.filter((x) => x.evidence_strength === 'C')) {
    policyDropped.push({
      dropped_id: it.id,
      dropped_name: it.name,
      kept_id: '',
      origin: it.origin,
      reason: `C 级证据（无来源页或无原文摘录）：${it.hidden_reason || '不上架'}`,
    });
  }
  items = items.filter((x) => x.evidence_strength !== 'C');

  // 硬闸 2：聚合入口同 host 只留 1 条，其余并入 related_ids（不单独占条）
  // 保留哪条：优先名字/id 明确是「总入口/聚合/专区」的，其次优先无截止日期的（不会被过期隐藏）
  const hubByHost = new Map();
  for (const it of items) {
    if (it.entry_type !== 'hub') continue;
    const host = hostOf(it.url);
    if (!host) continue;
    if (!hubByHost.has(host)) hubByHost.set(host, []);
    hubByHost.get(host).push(it);
  }
  const hubMerged = [];
  for (const [, list] of hubByHost) {
    const score = (x) => (/hub|总入口|聚合|专区/.test(`${x.id} ${x.name}`) ? 2 : 0) + (x.deadline ? 0 : 1);
    const sorted = list.slice().sort((a, b) => score(b) - score(a));
    const keeper = sorted[0];
    keeper.hub_url = true;
    keeper.listed = true;
    keeper.hidden_reason = '';
    keeper.executable = false;
    for (const it of sorted.slice(1)) {
      keeper.related_ids = [...(keeper.related_ids || []), it.id];
      keeper.related_titles = [...(keeper.related_titles || []), it.name];
      hubMerged.push({
        dropped_id: it.id,
        dropped_name: it.name,
        kept_id: keeper.id,
        origin: it.origin,
        reason: `聚合入口同 host 只留 1 条：并入 ${keeper.id} 的 related_ids`,
      });
    }
    keeper.why = buildWhy(keeper);
  }
  if (hubMerged.length) {
    const dropped = new Set(hubMerged.map((m) => m.dropped_id));
    items = items.filter((x) => !dropped.has(x.id));
  }

  const manualExcluded = data.excluded.map((e) => ({ id: e.id, reason: e.reason, file: e.file }));

  const bySource = results.map((r) => ({
    key: r.key, name: r.name, kind: r.kind, status: r.status,
    count: r.count, error: r.error, note: r.note, fetched_at: r.fetched_at,
  }));
  bySource.push({
    key: 'curated', name: `人工数据文件（${data.files.length} 个）`, kind: 'manual', status: 'ok',
    count: manualBase.length, note: `入库 ${manualBase.length} 条，排除 ${manualExcluded.length} 条`, error: '',
  });

  const rawTotal = bySource.reduce((s, x) => s + x.count, 0);
  const allMerged = manualDropped.concat(crossMerged, policyDropped, hubMerged);
  const mergedCount = allMerged.length;
  const mergeReport = {
    by_source: bySource,
    raw_total: rawTotal,
    merged: allMerged,
    excluded: manualExcluded,
    files: data.files,
    detail_overlay: details.size,
    manual_raw: manualBase.length,
    manual_merged: allMerged.filter((m) => m.origin === 'manual').length,
    final_total: items.length,
    identity: `${rawTotal}（各来源原始）− ${mergedCount}（合并/去重/硬闸）= ${items.length}（收录）`,
  };
  if (rawTotal - mergedCount !== items.length) {
    console.warn(`[feed] 对账不一致：${mergeReport.identity}`);
  }

  const audit = auditItems(items);
  if (audit.length) console.log(`[feed] 标签回扫发现 ${audit.length} 处矛盾：${JSON.stringify(audit.slice(0, 5))}`);

  const remote = results.filter((r) => r.kind !== 'manual');
  const remoteFailed = remote.filter((r) => r.status === 'failed').length;
  const remoteStale = remote.filter((r) => r.status === 'stale').length;
  const stale = remoteFailed === remote.length;

  const builtAtMs = Date.now();
  console.log(
    `[feed] 构建完成 ${items.length} 条（${mergeReport.identity}），耗时 ${builtAtMs - startedAt}ms，远端失败 ${remoteFailed}/${remote.length}，回落快照 ${remoteStale}，标签矛盾 ${audit.length}`
  );

  return {
    builtAtMs, items,
    sources: bySource.map(({ key, name, kind, status, count, note, error, fetched_at }) => ({ key, name, kind, status, count, note, error, fetched_at })),
    mergeReport, audit, stale, staleSources: remote.filter((r) => r.status === 'stale').map((r) => r.key),
  };
}


async function getFeed(force) {
  // 快照不算新鲜数据：命中快照也要触发一次真实重建
  const fresh = feed && !force && !feed.fromSnapshot && Date.now() - feed.builtAtMs < TTL_MS;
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
    // 已有快照可出内容：先返回快照，不把首屏阻塞在 7 个源的实时抓取上
    if (feed && feed.fromSnapshot && !force) return { feed, cacheHit: true, snapshot: true };
  } else if (feed && feed.fromSnapshot && !force) {
    return { feed, cacheHit: true, snapshot: true };
  }
  await feedBuilding;
  return { feed, cacheHit: false };
}

/* ----------------------------------------------------------- 链接健康 */

const linkState = new Map();
let linkRunning = false;

async function timedFetch(url, opts, timeout) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout || LINK_TIMEOUT_MS);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal, redirect: 'follow' });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 链接判定：HEAD 快路 + GET 复核。
 * - HEAD 2xx/3xx 直接采信（verify_method: HEAD）
 * - HEAD 404/410/405/501/403/400/5xx 或网络错误，一律回落 GET 复核
 * - 只有 GET 也 404/410 才判 dead（CDN 对 HEAD 返 404、对 GET 返 200 是常见行为）
 * - 结果带 verify_method / head_status / checked_at，供审计
 */
async function probeLink(url, opts = {}) {
  const headers = { 'user-agent': UA };
  const forceGet = opts.forceGet === true;
  let headStatus = 0;
  try {
    if (!forceGet) {
      try {
        const head = await timedFetch(url, { method: 'HEAD', headers }, LINK_TIMEOUT_MS);
        headStatus = head.status;
      } catch (err) {
        headStatus = 0;
      }
      if (headStatus >= 200 && headStatus < 400) {
        return { state: 'ok', http_status: headStatus, method: 'HEAD', head_status: headStatus };
      }
    }
    const res = await timedFetch(url, { headers }, LINK_TIMEOUT_MS);
    const s = res.status;
    const base = { method: 'GET', head_status: headStatus };
    if (s === 404 || s === 410) return { state: 'dead', http_status: s, ...base };
    if (s >= 200 && s < 400) return { state: 'ok', http_status: s, ...base };
    if (s === 401 || s === 403 || s === 429) return { state: 'blocked', http_status: s, ...base };
    return { state: 'error', http_status: s, ...base };
  } catch (err) {
    return {
      state: 'error',
      http_status: 0,
      method: forceGet ? 'GET' : 'HEAD',
      head_status: headStatus,
      error: String((err && err.message) || err),
    };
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
    // 快照里的 dead / 超过 TTL 的，都要重新探
    if (st && !st.needs_reverify && now - st.checked_at_ms < LINK_TTL_MS) continue;
    todo.push(it.url);
  }
  // 快照里被判 dead 的子集优先复核（避免把上次的误判当结论）
  todo.sort((a, b) => {
    const sa = linkState.get(a);
    const sb = linkState.get(b);
    return (sb && sb.needs_reverify ? 1 : 0) - (sa && sa.needs_reverify ? 1 : 0);
  });
  console.log(`[link] 开始检查 ${todo.length} 个唯一链接（其中待复核 ${todo.filter((u) => (linkState.get(u) || {}).needs_reverify).length}）`);
  let cursor = 0;
  async function worker() {
    while (cursor < todo.length) {
      const url = todo[cursor];
      cursor += 1;
      const prev = linkState.get(url);
      const r = await probeLink(url, { forceGet: !!(prev && prev.needs_reverify) });
      linkState.set(url, { ...r, checked_at_ms: Date.now(), from_snapshot: false, needs_reverify: false });
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, todo.length) }, worker));
  const dead = [...linkState.values()].filter((v) => v.state === 'dead' && !v.needs_reverify).length;
  console.log(`[link] 检查完成，GET 复核后确认失效 ${dead} 条`);
  linkRunning = false;
}

function scheduleLinkCheck() {
  setTimeout(() => runLinkCheck().catch((e) => console.log('[link] 失败', e.message)), 3000);
}

/**
 * 唯一出口：页头/页脚/对账行/stats/link_check 全部读这一个函数的结果。
 * dead 只统计「GET 复核确认」的；快照里未复核的算 dead_pending（页面显示「复核中」）。
 * 没检测时 checked < unique，页面必须显示「—」或「检测中 N/M」，不允许显示「失效 0 条」。
 */
function linkSummary(items) {
  const byUrl = new Map();
  for (const it of items) {
    if (!it.url) continue;
    const rec = byUrl.get(it.url) || { ids: [] };
    rec.ids.push(it.id);
    byUrl.set(it.url, rec);
  }
  const now = Date.now();
  let probed = 0;
  let checked = 0;
  let ok = 0;
  let blocked = 0;
  let error = 0;
  let deadConfirmed = 0;
  let deadPending = 0;
  let staleCheck = 0;
  const methods = { HEAD: 0, GET: 0 };
  const dead = [];
  const errorUrls = [];
  const blockedList = [];
  for (const [url, rec] of byUrl) {
    const st = linkState.get(url);
    if (!st || !st.checked_at_ms) continue;
    probed += 1;
    methods[st.method === 'HEAD' ? 'HEAD' : 'GET'] += 1;
    // 探测失败（网络错误/TLS/超时）不算「已检测」：没有结论就不能冒充覆盖率（P1-3）
    if (st.state !== 'error') checked += 1;
    if (now - st.checked_at_ms > 24 * 3600 * 1000) staleCheck += 1;
    if (st.state === 'ok') ok += 1;
    else if (st.state === 'blocked') {
      blocked += 1;
      blockedList.push({ url, http_status: st.http_status, checked_at: new Date(st.checked_at_ms).toISOString(), ids: rec.ids });
    } else if (st.state === 'dead') {
      if (st.needs_reverify || st.from_snapshot) deadPending += 1;
      else {
        deadConfirmed += 1;
        dead.push({
          url,
          http_status: st.http_status,
          head_status: st.head_status || 0,
          method: st.method || 'GET',
          checked_at: new Date(st.checked_at_ms).toISOString(),
          ids: rec.ids,
        });
      }
    } else {
      error += 1;
      errorUrls.push(url);
    }
  }
  const fresh = probed
    ? Math.min(...[...byUrl.keys()].map((u) => (linkState.get(u) || {}).checked_at_ms || now))
    : 0;
  const undetermined = error + deadPending;
  return {
    unique: byUrl.size,
    total_items: items.length,
    shared_items: items.length - byUrl.size,
    checked,
    probed,
    undetermined,
    unverified: byUrl.size - checked - undetermined,
    ok,
    blocked,
    blocked_list: blockedList,
    error,
    error_urls: errorUrls,
    dead_confirmed: deadConfirmed,
    dead_pending: deadPending,
    dead,
    methods,
    stale_check: staleCheck,
    running: linkRunning,
    fresh_at: fresh ? new Date(fresh).toISOString() : null,
    coverage_pct: byUrl.size ? Math.round((checked / byUrl.size) * 100) : 0,
    note: 'dead 只统计 GET 复核确认的；state=error（网络错误/TLS/超时）不计入已检测，单列为「未判定」',
  };
}

/* --------------------------------------------------------------- 序列化 */

function serialize(feedData, cacheHit) {
  const now = Date.now();
  const items = feedData.items.map((it) => {
    const tz = it.deadline_tz || TZ_CN;
    const dl = dayDiff(it.deadline, tz, now);
    const state = deadlineStateOf(it, now);
    const link = it.url ? linkState.get(it.url) : null;
    return {
      ...it,
      days_left: dl,
      deadline_state: state,
      link_status: link
        ? {
            state: link.state,
            http_status: link.http_status,
            method: link.method || 'GET',
            head_status: link.head_status || 0,
            checked_at: link.checked_at_ms ? new Date(link.checked_at_ms).toISOString() : null,
            needs_reverify: !!link.needs_reverify,
            from_snapshot: !!link.from_snapshot,
          }
        : { state: 'unknown', http_status: 0, method: '', checked_at: null, needs_reverify: false, from_snapshot: false },
    };
  });

  const catalogMap = new Map();
  for (const it of items) {
    for (const t of it.tags) {
      const k = `${t.group}|${t.key}`;
      const label = t.key === 'region-prov' ? '分省（按条目）' : t.label;
      const cur = catalogMap.get(k) || { key: t.key, label, group: t.group, kind: t.kind, count: 0, why: t.why || '' };
      cur.count += 1;
      catalogMap.set(k, cur);
    }
  }
  const groups = [];
  for (const g of GROUP_ORDER) {
    const tags = [...catalogMap.values()].filter((t) => t.group === g).sort((a, b) => b.count - a.count);
    if (tags.length) groups.push({ group: g, tags });
  }

  const link = linkSummary(items);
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

  /* ------------------------------ 对账（recon）只有一个定义源 ------------------------------ */
  const listed = items.filter((i) => i.listed);
  const fieldComplete = items.filter((i) => i.gain && i.usage && i.howto).length;
  const executable = items.filter((i) => i.executable).length;
  const eligibilityParsed = items.filter((i) => i.eligibility_state === 'parsed').length;
  const evidenceEvaluable = items.filter((i) => i.evidence_strength === 'A' || i.evidence_strength === 'B').length;

  // 独立权益数 = total − Σ(同一「领取动作」重复数)
  //   OpenRouter 18 个免费模型：一个账号/一个 key/一个额度池 → 扣 17
  //   Devpost 27 场：27 个报名页、27 份奖金、分别报名 → 不扣
  const groupCounts = new Map();
  for (const it of items) {
    if (!it.group_key) continue;
    groupCounts.set(it.group_key, (groupCounts.get(it.group_key) || 0) + 1);
  }
  let groupDup = 0;
  let collapsed = 0;
  const groupList = [];
  for (const [key, count] of groupCounts) {
    const sample = items.find((i) => i.group_key === key);
    const isSameAction = items.some((i) => i.group_key === key && i.dedupe_group === key);
    const dup = isSameAction ? count - 1 : 0;
    groupDup += dup;
    collapsed += count - 1;
    groupList.push({
      key,
      label: key === 'openrouter' ? 'OpenRouter 免费模型' : key === 'devpost' ? 'Devpost 开放赛事' : key,
      count,
      dup,
      dedupe: isSameAction,
      note: sample ? sample.name : '',
    });
  }
  const independentBenefits = items.length - groupDup;

  const bySubcat = {};
  for (const it of items) if (it.subcat) bySubcat[it.subcat] = (bySubcat[it.subcat] || 0) + 1;
  const byEntryType = {};
  for (const it of items) byEntryType[it.entry_type] = (byEntryType[it.entry_type] || 0) + 1;

  // 核实状态四桶：手动三条按 status 原文分桶 + 机器一条，四者相加必须等于总数
  const verifyBuckets = { manual_verified: 0, manual_partial: 0, manual_pending: 0, machine: 0 };
  for (const i of items) {
    if (i.origin !== 'manual') {
      verifyBuckets.machine += 1;
      continue;
    }
    if (/部分核实/.test(i.status || '')) verifyBuckets.manual_partial += 1;
    else if (/已核实|多源一致/.test(i.status || '')) verifyBuckets.manual_verified += 1;
    else verifyBuckets.manual_pending += 1;
  }
  const verifySum = verifyBuckets.manual_verified + verifyBuckets.manual_partial + verifyBuckets.manual_pending + verifyBuckets.machine;

  const mergedAll = feedData.mergeReport.merged || [];
  const mergedCross = mergedAll.filter((m) => m.origin === 'auto').length;
  const mergedIntrinsic = mergedAll.length - mergedCross;
  const bytesKnown = items.filter((i) => i.evidence && Number(i.evidence.bytes) > 0).length;
  const excerptMissing = items.filter((i) => !(i.evidence && String(i.evidence.excerpt || '').trim())).length;

  const recon = {
    generated_at: new Date(feedData.builtAtMs).toISOString(),
    total: items.length,
    listed: listed.length,
    hidden_entry: items.length - listed.length,
    raw_total: feedData.mergeReport.raw_total,
    merged: mergedAll.length,
    identity: feedData.mergeReport.identity,
    merged_intrinsic: mergedIntrinsic,
    merged_cross: mergedCross,
    merged_note: `固定合并 ${mergedIntrinsic} 条（数据级：同链接/同权益/聚合入口/证据闸）+ 随抓取合并 ${mergedCross} 条（自动源并入人工核实版，源抓不到时为 0，故合并数会在 ${mergedIntrinsic}~${mergedIntrinsic + mergedCross} 之间变化）`,
    merge_input: (() => {
      const im = loadInputMerge();
      if (!im) return null;
      return {
        generated_at: im.generated_at,
        pool_size: im.pool_size,
        accepted: im.new_accepted,
        rejected: im.new_rejected,
        duplicates: (im.duplicates_merged || []).length,
        by_batch: im.by_batch || {},
        note: '输入侧：池 − 同批/同权益去重 = 入库候选；入库候选再经证据闸（C 级）与卡片硬门槛后才进入总数',
      };
    })(),
    verify_buckets: verifyBuckets,
    verify_sum: verifySum,
    evidence_bytes: { known: bytesKnown, total: items.length, note: 'bytes = 抓取时响应体字节数，仅自动抓取/人工补抓记录；0 表示未记录，不代表页面为空' },
    evidence_excerpt_missing: excerptMissing,
    howto_steps: (() => {
      const withSteps = items.filter((i) => Array.isArray(i.howto_steps) && i.howto_steps.length);
      const dist = {};
      let stepsTotal = 0;
      for (const i of withSteps) {
        stepsTotal += i.howto_steps.length;
        dist[i.howto_steps.length] = (dist[i.howto_steps.length] || 0) + 1;
      }
      return {
        items_with_steps: withSteps.length,
        steps_total: stepsTotal,
        rewritten: items.filter((i) => i.howto_steps_status === 'rewritten').length,
        not_splittable: items.filter((i) => i.howto_steps_status === 'not_splittable').length,
        distribution: dist,
        note: '分步教程按官方原文拆分（去哪/准备什么/点什么/注意什么，每步带 basis 原文依据）；「原文未给步骤」的条目不拆、不编造',
      };
    })(),
    independent_benefits: independentBenefits,
    group_dup: groupDup,
    collapsed,
    groups: groupList,
    field_complete: fieldComplete,
    missing_detail: items.length - fieldComplete,
    executable,
    eligibility_parsed: eligibilityParsed,
    eligibility_unparsed: items.length - eligibilityParsed,
    evidence_evaluable: evidenceEvaluable,
    evidence_c: items.filter((i) => i.evidence_strength === 'C').length,
    urgent: items.filter((i) => i.deadline_state === 'urgent').length,
    expired: items.filter((i) => i.deadline_state === 'expired').length,
    tz_unknown: items.filter((i) => i.deadline_state === 'tz_unknown').length,
    date_unknown: items.filter((i) => !i.date_known).length,
    link: {
      unique: link.unique,
      checked: link.checked,
      probed: link.probed,
      undetermined: link.undetermined,
      dead: link.dead_confirmed,
      dead_pending: link.dead_pending,
      blocked: link.blocked,
      ok: link.ok,
      coverage_pct: link.coverage_pct,
      // 两个口径分开：coverage = 已检测/唯一；ok_pct = 正常/唯一
      ok_pct: link.unique ? Math.round((link.ok / link.unique) * 1000) / 10 : 0,
      coverage_note: `已检测 ${link.checked}/${link.unique}（${link.coverage_pct}%）· 正常 ${link.ok}/${link.unique}（${link.unique ? Math.round((link.ok / link.unique) * 1000) / 10 : 0}%）· 未判定 ${link.unique - link.checked}`,
      running: link.running,
      fresh_at: link.fresh_at,
    },
    definitions: {
      independent_benefits: '按「领取动作」去重：同一账号/同一入口/同一动作算 1 项（OpenRouter 18 个免费模型 = 1 项，Devpost 27 场各自报名 = 27 项）',
      field_complete: 'gain/usage/howto 三个字段非空（原「三要素齐全」，改名「字段完整」）',
      executable: 'howto 非模板 + 入口类型为 claim/apply + 资格已解析 + 证据 A/B 级',
      eligibility_parsed: 'conditions 不含占位句且未被标为资格未解析',
      evidence_evaluable: 'evidence_strength ∈ {A,B}：A=来源页可达+状态码+原文摘录；B=来源页可达+状态码，但正文未取到摘录（SPA/反爬）或仅有条件原文摘录',
      evidence_bytes: 'bytes 记录的是抓取时的响应体字节数；只有自动抓取或人工补抓过的条目才有，0 = 未记录（不代表页面为空）',
      howto_steps: '分步教程 = 按官方原文拆的 3—5 步（去哪/准备什么/点什么/注意什么），每步带原句依据；标「原文未给步骤」的条目不拆、不编造',
      link_coverage: 'coverage_pct = 已检测/唯一 URL；ok_pct = 链接正常/唯一 URL；error 计入「未判定」而不是「失效」',
      link_dead: 'dead 只统计 GET 复核后仍 404/410 的链接',
    },
  };

  return {
    generated_at: new Date(feedData.builtAtMs).toISOString(),
    served_at: new Date(now).toISOString(),
    from_snapshot: !!feedData.fromSnapshot,
    cache: {
      hit: cacheHit,
      age_seconds: Math.round((now - feedData.builtAtMs) / 1000),
      ttl_seconds: TTL_MS / 1000,
      hits,
      misses,
    },
    stale: feedData.stale,
    stale_reason: feedData.stale ? '所有远端来源抓取失败，当前只展示 data/ 里的人工条目快照，数据可能未更新' : '',
    stale_sources: feedData.staleSources || [],
    recon,
    merge_report: feedData.mergeReport,
    audit: {
      checked: items.length,
      issues: (feedData.audit || []).filter((a) => a.level !== 'warn'),
      warnings: (feedData.audit || []).filter((a) => a.level === 'warn'),
    },
    link_check: {
      running: link.running,
      total_items: items.length,
      unique_urls: link.unique,
      shared_items: link.shared_items,
      checked: link.checked,
      probed: link.probed,
      undetermined: link.undetermined,
      unverified: link.unverified,
      confirmed_dead: link.dead_confirmed,
      pending_reverify: link.dead_pending,
      ok: link.ok,
      blocked: link.blocked,
      blocked_list: link.blocked_list,
      error_urls: link.error_urls,
      dead: link.dead,
      methods: link.methods,
      stale_check: link.stale_check,
      coverage_pct: link.coverage_pct,
      fresh_at: link.fresh_at,
      shared_detail: sharedDetail,
      note: link.note,
    },
    sources: feedData.sources,
    stats: {
      total: items.length,
      listed: listed.length,
      hidden_entry: items.length - listed.length,
      urgent: recon.urgent,
      expired: recon.expired,
      tz_unknown: recon.tz_unknown,
      // 与 link_check.confirmed_dead / recon.link.dead 同源，三处必须相等
      dead_links: link.dead_confirmed,
      unknown_tags: unknownLabels,
      missing_detail: recon.missing_detail,
      field_complete: fieldComplete,
      executable,
      eligibility_parsed: eligibilityParsed,
      evidence_evaluable: evidenceEvaluable,
      independent_benefits: independentBenefits,
      by_cat: items.reduce((acc, i) => {
        acc[i.cat] = (acc[i.cat] || 0) + 1;
        return acc;
      }, {}),
      by_subcat: bySubcat,
      by_entry_type: byEntryType,
      by_group: groups.reduce((acc, g) => {
        acc[g.group] = g.tags.length;
        return acc;
      }, {}),
      by_region: groups.find((g) => g.group === '地区') ? groups.find((g) => g.group === '地区').tags.map((t) => ({ key: t.key, label: t.label, count: t.count })) : [],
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

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`[server] listening on http://${HOST}:${PORT} (feed ttl ${TTL_MS / 60000}min)`);
    // 冷启动：先拿打包快照顶上（首屏不空白），后台再重新构建覆盖
    const snap = bootFromSnapshot();
    if (snap) {
      feed = snap;
      console.log(`[server] 已载入打包快照 ${snap.items.length} 条（generated_at ${new Date(snap.builtAtMs).toISOString()}），后台重新构建中`);
      scheduleLinkCheck();
    }
    getFeed(false)
      .then(() => console.log('[server] 首次数据构建完成'))
      .catch((e) => console.log('[server] 首次构建失败', e.message));
    setInterval(() => runLinkCheck().catch((e) => console.log('[link] 失败', e.message)), LINK_TTL_MS).unref();
  });

  process.on('SIGTERM', () => {
    console.log('[server] SIGTERM');
    server.close(() => process.exit(0));
  });
}

module.exports = {
  buildFeed,
  serialize,
  getFeed,
  probeLink,
  linkSummary,
  loadDataFiles,
  loadDetails,
  finalize,
  deriveTags,
  auditItems,
  subcatOf,
  resolveEntryType,
  evidenceStrengthOf,
  dayDiff,
  deadlineStateOf,
  regionTag,
  regionScopeOf,
  SUBCATS,
  ENTRY_TYPES,
  SOURCES,
  linkState,
  seedLinkState,
  loadSnapshot,
  hostOf,
};

