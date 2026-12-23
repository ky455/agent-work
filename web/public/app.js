'use strict';

const STORE_KEY = 'campus-radar-profile-v1';

const CAT_CLASS = {
  比赛: 'tag--contest',
  学生福利: 'tag--welfare',
  AI额度: 'tag--ai',
  校园活动: 'tag--event',
  新人福利: 'tag--newbie',
};

const COND_GROUPS = ['身份', '学历', '邮箱', '绑卡', '地区', '参与方式'];

const state = {
  feed: null,
  view: 'tag',
  cats: new Set(),
  subcats: new Set(),
  tags: new Set(),
  q: '',
  showExpired: false,
  showHidden: false,
  expanded: new Set(),
  moreGroups: new Set(),
  drawerOpen: false,
  profile: { degree: '', grade: '', email: '', card: '', region: '', cats: [] },
  dim: true,
  hide: false,
};

const el = {
  statusbar: document.getElementById('statusbar'),
  statusbarToggle: document.getElementById('statusbarToggle'),
  moreTags: document.getElementById('moreTags'),
  moreTagsCount: document.getElementById('moreTagsCount'),
  sourceChips: document.getElementById('sourceChips'),
  dataStamp: document.getElementById('dataStamp'),
  staleBanner: document.getElementById('staleBanner'),
  reloadBtn: document.getElementById('reloadBtn'),
  viewTabs: document.getElementById('viewTabs'),
  profilePanel: document.getElementById('profilePanel'),
  pCats: document.getElementById('pCats'),
  profileSummary: document.getElementById('profileSummary'),
  catChips: document.getElementById('catChips'),
  subcatRow: document.getElementById('subcatRow'),
  subcatChips: document.getElementById('subcatChips'),
  tagFilters: document.getElementById('tagFilters'),
  searchInput: document.getElementById('searchInput'),
  clearSearch: document.getElementById('clearSearch'),
  showExpired: document.getElementById('showExpired'),
  showHidden: document.getElementById('showHidden'),
  clearFilters: document.getElementById('clearFilters'),
  openFilters: document.getElementById('openFilters'),
  closeFilters: document.getElementById('closeFilters'),
  filterCount: document.getElementById('filterCount'),
  filtersPanel: document.getElementById('filtersPanel'),
  drawerMask: document.getElementById('drawerMask'),
  resultMeta: document.getElementById('resultMeta'),
  grid: document.getElementById('cardGrid'),
  empty: document.getElementById('emptyState'),
  resetFilter: document.getElementById('resetFilter'),
  toast: document.getElementById('toast'),
  footStats: document.getElementById('footStats'),
};

/* ------------------------------------------------------------ 小工具 */

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return String(url || '');
  }
}

function isHttp(url) {
  return /^https?:\/\//i.test(String(url || ''));
}

let toastTimer = null;
function toast(msg) {
  el.toast.textContent = msg;
  el.toast.classList.add('is-show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.remove('is-show'), 2600);
}

/**
 * 截止时间：日历年差（不是毫秒除法）。
 * 0 = 今天截止；-1 = 昨天已过期。原实现在截止后 24 小时内会算出 -0，
 * 而 -0 < 0 为 false → 既不过期又显示「今天截止」，这里彻底改掉。
 */
function dayDiffCN(deadline) {
  const m = String(deadline || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  const a = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const b = Date.UTC(get('year'), get('month') - 1, get('day'));
  const d = Math.round((a - b) / 86400000);
  return d === 0 ? 0 : d;
}

function deadlineInfo(item) {
  if (!item.deadline) {
    return {
      days: null,
      kind: item.deadline_state === 'undecided' ? 'undecided' : 'standing',
      label: item.deadline_state === 'undecided' ? '时间未定' : '常设',
    };
  }
  if (item.deadline_tz === 'unknown') {
    return { days: null, kind: 'tz_unknown', label: '时区未标' };
  }
  const days = dayDiffCN(item.deadline);
  if (days === null) return { days: null, kind: 'undecided', label: '时间未定' };
  if (days < 0) return { days, kind: 'expired', label: `已过期 ${Math.abs(days)} 天` };
  if (days === 0) return { days, kind: 'urgent', label: '今天截止' };
  if (days <= 7) return { days, kind: 'urgent', label: `剩 ${days} 天` };
  return { days, kind: 'active', label: `剩 ${days} 天` };
}

/** 链接三态：未检测 → —；快照里的 dead → 复核中；GET 复核后才是「失效」 */
function linkInfo(item) {
  const ls = item.link_status || {};
  if (!ls.checked_at) return { kind: 'unchecked', label: '—', title: '尚未检测' };
  if (ls.state === 'dead' && (ls.needs_reverify || ls.from_snapshot))
    return { kind: 'recheck', label: '复核中', title: '上次检测疑为失效，正在用 GET 复核，未确认前不算失效' };
  if (ls.state === 'dead')
    return {
      kind: 'dead',
      label: `链接失效 ${ls.http_status || ''}`.trim(),
      title: `GET 复核 ${ls.checked_at} 返回 ${ls.http_status}`,
    };
  if (ls.state === 'blocked') return { kind: 'blocked', label: '访问受限', title: `返回 ${ls.http_status}（403/429 等，不等于失效）` };
  if (ls.state === 'error') return { kind: 'error', label: '检测失败', title: '网络错误，未判死' };
  return { kind: 'ok', label: '链接正常', title: `${ls.method || 'GET'} ${ls.http_status} · ${ls.checked_at}` };
}

function tagLabels(item, groups) {
  return item.tags.filter((t) => groups.includes(t.group));
}

function hasTag(item, key) {
  return item.tags.some((t) => t.key === key);
}

/* ------------------------------------------------------------ 画像匹配 */

/**
 * 三态判定：符合 / 不符合 / 未能判定。
 * 「原文没写」不等于「符合」——未解析一律进未知桶，不给用户假承诺。
 */
function profileVerdict(item, p) {
  const blocks = [];
  const unknowns = [];
  const notInSchool = p.degree === '非在校' || p.grade === '已毕业';

  if (notInSchool && item.need_student === true) blocks.push('该条目需要在校学生身份');

  // 学历：原文没写学历 ≠ 你能领；专科只列本硕博也是「未能判定」（P1-9，原来的 bachelor-plus 键在 tag_catalog 里不存在，规则永不触发）
  if (hasTag(item, 'degree-unknown')) unknowns.push('原文未写学历要求，机器无依据判定你是否符合');
  else if (p.degree === '专科' && hasTag(item, 'degree-partial')) unknowns.push('原文只列本科/硕士/博士，未提专科，需自行确认');
  else if (p.degree === '专科' && hasTag(item, 'bachelor-plus')) blocks.push('原文注明仅本科及以上');

  if (p.email === '无' && item.need_email === true) blocks.push('需要学校邮箱，你目前没有');
  if (p.card === '无' && item.need_card === true) blocks.push('需要信用卡／外币卡，你目前没有');

  // 地区：按集合判断（「大陆及港澳台」不能只算港澳台，P0-2）
  const scopes = item.region_scopes && item.region_scopes.length ? item.region_scopes : [item.region_scope || 'unknown'];
  const regionUnknown = scopes.length === 1 && scopes[0] === 'unknown';
  const cnOk = scopes.some((x) => x === 'cn' || x === 'global' || x === 'prov' || x === 'school');
  const hmtOk = scopes.some((x) => x === 'hmt' || x === 'global');
  const overseasOk = scopes.some((x) => x === 'overseas' || x === 'global');
  if (!regionUnknown) {
    if (p.region === '中国大陆' && !cnOk)
      blocks.push(scopes.includes('hmt') ? '该条目仅港澳台适用' : scopes.includes('not-cn') ? '原文标注中国大陆不适用' : '该条目在中国大陆不适用');
    if (p.region === '港澳台' && !hmtOk) blocks.push(cnOk ? '该条目标注中国大陆专用' : '该条目仅海外（非港澳台）适用');
    if (p.region === '海外' && !overseasOk) blocks.push(cnOk ? '该条目标注中国大陆专用' : '该条目仅港澳台适用');
  }

  if (p.cats.length && !p.cats.includes(item.cat)) blocks.push(`类别不在你勾选的「${p.cats.join(' / ')}」内`);

  if (item.eligibility_state === 'unparsed')
    unknowns.push('官方原文未给出可判定资格（机器未解析），需到官方页确认');

  return { blocks, unknowns, verdict: blocks.length ? 'no' : unknowns.length ? 'unknown' : 'yes' };
}

function profileIsEmpty(p) {
  return !p.degree && !p.grade && !p.email && !p.card && !p.region && p.cats.length === 0;
}

function gradeNote(item, p) {
  if (!p.grade) return '';
  if (item.grad_after) return `毕业时间限制：不早于 ${item.grad_after}（原文）`;
  return '该条未限年级（数据里没有年级字段，不做推断）';
}

/* ------------------------------------------------------------ 渲染：状态 */

function renderStatus() {
  const f = state.feed;
  if (!f) return;
  const recon = f.recon || {};
  const lc = f.link_check || {};

  el.sourceChips.innerHTML = f.sources
    .map((s) => {
      const cls =
        s.status === 'failed' ? 'source-chip is-failed' : s.status === 'stale' ? 'source-chip is-stale' : 'source-chip';
      const title = s.status === 'failed' ? `抓取失败：${esc(s.error)}` : esc(s.note || '');
      const txt = s.status === 'failed' ? '抓取失败' : s.status === 'stale' ? `${s.count} 条（未更新）` : `${s.count} 条`;
      return `<span class="${cls}" title="${title}"><i></i>${esc(s.name)}<small>${txt}</small></span>`;
    })
    .join('');

  const okSources = f.sources.filter((s) => s.status === 'ok').length;
  const staleSources = f.sources.filter((s) => s.status === 'stale');
  const gen = new Date(f.generated_at);
  const ageMin = Math.max(0, Math.round((Date.now() - gen.getTime()) / 60000));
  const auditIssues = (f.audit && f.audit.issues) || [];
  const sharedTip = (lc.shared_detail || []).map((s) => `${s.ids.length} 条共用：${s.url}`).join('\n');

  // 链接三态：没检测完不显示「失效 0 条」
  // 已检测 = 有结论（ok/受限/失效）；网络错误单列「未判定」，不冒充覆盖率（P1-3）
  const undetermined = lc.undetermined || 0;
  const okPct = recon.link && typeof recon.link.ok_pct === 'number' ? recon.link.ok_pct : 0;
  const covPct = lc.unique_urls ? Math.round((lc.checked / lc.unique_urls) * 100) : 0;
  // 三个状态分开说：没探过 / 还在探 / 探完（探完也要把「已检测率」和「正常率」都写出来）
  const linkLine = !lc.checked
    ? `链接未检测 0/${lc.unique_urls} · 失联 —`
    : lc.running && lc.checked < lc.unique_urls
      ? `链接检测中 ${lc.checked}/${lc.unique_urls}（${covPct}%）· 正常 ${lc.ok}（${okPct}%）`
      : `链接：已检测 ${lc.checked}/${lc.unique_urls}（${covPct}%）· 正常 ${lc.ok}/${lc.unique_urls}（${okPct}%，GET 复核）· 失联 ${lc.confirmed_dead} · 未判定 ${lc.unique_urls - lc.checked}`;

  el.dataStamp.innerHTML =
    `数据生成 ${gen.toLocaleString('zh-CN', { hour12: false })}（${ageMin} 分钟前）· ` +
    `${okSources}/${f.sources.length} 个来源正常${staleSources.length ? ` · ${staleSources.length} 个用快照` : ''} · 缓存 TTL ${Math.round(f.cache.ttl_seconds / 60)} 分钟` +
    (f.from_snapshot ? ' · <span class="recon-warn">首屏来自打包快照，正在刷新</span>' : '') +
    `<br /><span class="recon" title="${esc(sharedTip || '没有共用链接')}">对账：${esc(recon.identity || '—')}；` +
    `独立权益 ${recon.independent_benefits} 项（同组折叠 ${recon.collapsed} 条，其中同领取动作扣 ${recon.group_dup} 条）；${linkLine}` +
    `${auditIssues.length ? ` · <span class="recon-warn">标签回扫 ${auditIssues.length} 处矛盾</span>` : ' · 标签回扫 0 处矛盾'}</span>`;

  el.staleBanner.hidden = !(f.stale || staleSources.length);
  if (f.stale) {
    el.staleBanner.textContent = `⚠ 数据可能未更新：${f.stale_reason}`;
  } else if (staleSources.length) {
    el.staleBanner.textContent = `⚠ 部分来源抓取失败，已回落上次成功快照并标注「未更新」：${staleSources
      .map((s) => s.name)
      .join('、')}`;
  }

  const items = f.items;
  const allConclusive = lc.checked >= lc.unique_urls && !(lc.undetermined > 0);
  const deadShown = allConclusive ? lc.confirmed_dead : lc.checked >= lc.unique_urls ? `${lc.confirmed_dead}*` : '—';
  // 核实状态四桶：直接读 recon，避免「部分核实」这类状态被漏数导致相加 ≠ 总数（P1-1）
  const vb = recon.verify_buckets || {};
  const manualVerified = vb.manual_verified || 0;
  const manualPartial = vb.manual_partial || 0;
  const machineVerified = vb.machine || 0;

  document.querySelector('[data-stat="total"]').textContent = String(items.length);
  document.querySelector('[data-stat="independent"]').textContent = `${recon.independent_benefits} 项独立权益`;
  document.querySelector('[data-stat="urgent"]').textContent = String(recon.urgent);
  document.querySelector('[data-stat="eligibility"]').textContent = String(recon.eligibility_parsed);
  document.querySelector('[data-stat="dead"]').textContent = String(deadShown);
  document.querySelector('[data-stat="deadNote"]').textContent = lc.undetermined
    ? `链接失效（${lc.undetermined} 条未判定）`
    : '链接失效';
  document.querySelector('[data-stat="dead"]').title = lc.undetermined
    ? `${lc.undetermined} 个链接探测时网络失败/超时（TLS、反爬），不算已检测也不算失效：${lc.error_urls ? lc.error_urls.join(' ') : ''}`
    : 'GET 复核后仍 404/410 才算失效';
  const pendingVerify = vb.manual_pending || 0;
  const verifySum = manualVerified + manualPartial + pendingVerify + machineVerified;
  document.querySelector('[data-stat="verifiedNote"]').textContent =
    `人工已核实 ${manualVerified} + 部分核实 ${manualPartial} + 待核实 ${pendingVerify} + 接口/页面解析 ${machineVerified} = ${verifySum} 条` +
    (verifySum === items.length ? '' : `（⚠ 与总数 ${items.length} 不一致）`);

  el.footStats.textContent =
    `当前 ${items.length} 条 · 独立权益 ${recon.independent_benefits} 项（同组折叠 ${recon.collapsed} 条）· ` +
    `字段完整 ${recon.field_complete}/${recon.total} · 可照做 ${recon.executable} · 资格已解析 ${recon.eligibility_parsed}/${recon.total} · ` +
    `7 天内到期 ${recon.urgent} 条 · 已过期 ${recon.expired} 条 · 时区未标 ${recon.tz_unknown} 条 · ` +
    `链接失效 ${deadShown} 条（未判定 ${undetermined}）· 入口待补 ${recon.hidden_entry} 条 · ` +
    `合并去重 ${recon.merged} 条（固定 ${recon.merged_intrinsic ?? recon.merged} + 随抓取 ${recon.merged_cross ?? 0}）· ` +
    `字节已记录 ${(recon.evidence_bytes && recon.evidence_bytes.known) || 0}/${recon.total} · ${f.generated_at}`;

  document.querySelectorAll('[data-expired-toggle]').forEach((c) => {
    c.checked = state.showExpired;
  });
  updateFilterBadge();
}

/* ------------------------------------------------------------ 渲染：筛选 */

function renderCatChips() {
  const counts = state.feed.stats.by_cat || {};
  const cats = Object.keys(counts).sort((a, b) => counts[b] - counts[a]);
  const all = `<button class="chip${state.cats.size === 0 ? ' is-active' : ''}" type="button" data-cat="">全部<b>${state.feed.items.length}</b></button>`;
  el.catChips.innerHTML =
    all +
    cats
      .map(
        (c) =>
          `<button class="chip${state.cats.has(c) ? ' is-active' : ''}" type="button" data-cat="${esc(c)}">${esc(c)}<b>${counts[c]}</b></button>`
      )
      .join('');
}

function renderSubcatChips() {
  const f = state.feed;
  if (!f) return;
  // 二级分类覆盖 15 个值域；计数按当前「类别」勾选范围算，和分类统计能对上
  // 与「分类统计」同口径：都按全部收录条目算（含入口待补），保证 Σ子类 = Σ分类 = 总数
  const pool = f.items.filter((i) => state.cats.size === 0 || state.cats.has(i.cat));
  const counts = {};
  for (const i of pool) if (i.subcat) counts[i.subcat] = (counts[i.subcat] || 0) + 1;
  const keys = Object.keys(counts).sort((a, b) => counts[b] - counts[a]);
  el.subcatRow.hidden = keys.length === 0;
  if (!keys.length) return;
  const total = keys.reduce((n, k) => n + counts[k], 0);
  el.subcatChips.innerHTML =
    `<button class="chip chip--sub${state.subcats.size === 0 ? ' is-active' : ''}" type="button" data-subcat="">全部二级<b>${total}</b></button>` +
    keys
      .map(
        (k) =>
          `<button class="chip chip--sub${state.subcats.has(k) ? ' is-active' : ''}" type="button" data-subcat="${esc(k)}" title="二级分类：${esc(k)}">${esc(k)}<b>${counts[k]}</b></button>`
      )
      .join('');
}

function renderTagFilters() {
  el.tagFilters.innerHTML = state.feed.tag_catalog
    .filter((g) => COND_GROUPS.includes(g.group))
    .map((g) => {
      const expand = state.moreGroups.has(g.group);
      const sorted = g.tags.slice().sort((a, b) => b.count - a.count);
      const visible = expand
        ? sorted
        : sorted.filter((t, i) => i < 6 || t.count > 1 || state.tags.has(t.key));
      const hiddenCount = sorted.length - visible.length;
      return (
        `<div class="tag-group"><span class="tag-group-name">${esc(g.group)}</span>` +
        `<div class="tag-list${visible.length < sorted.length ? ' tag-list--clipped' : ''}">` +
        visible
          .map(
            (t) =>
              `<button class="tagbtn${state.tags.has(t.key) ? ' is-active' : ''}" type="button" data-tag="${esc(t.key)}" title="${esc(t.why || (t.kind === 'text' ? '机器从条件文案抽取，可能不准' : '来自结构化字段'))}">${esc(t.label)}<i>${t.count}</i></button>`
          )
          .join('') +
        (hiddenCount > 0
          ? `<button class="tagbtn tagbtn--more" type="button" data-more="${esc(g.group)}">更多(${hiddenCount})</button>`
          : expand && sorted.length > 6
            ? `<button class="tagbtn tagbtn--more" type="button" data-more="${esc(g.group)}">收起</button>`
            : '') +
        '</div></div>'
      );
    })
    .join('');
  updateMoreTags();
}

function updateFilterBadge() {
  const n = state.cats.size + state.subcats.size + state.tags.size + (state.q ? 1 : 0) + (state.showExpired ? 1 : 0) + (state.showHidden ? 1 : 0);
  if (el.filterCount) el.filterCount.textContent = n ? ` · 已选 ${n}` : '';
  if (el.openFilters) el.openFilters.classList.toggle('is-active', n > 0);
}

function renderProfileForm() {
  document.getElementById('pDegree').value = state.profile.degree;
  document.getElementById('pGrade').value = state.profile.grade;
  document.getElementById('pEmail').value = state.profile.email;
  document.getElementById('pCard').value = state.profile.card;
  document.getElementById('pRegion').value = state.profile.region;
  document.getElementById('pDim').checked = state.dim;
  document.getElementById('pHide').checked = state.hide;

  const cats = Object.keys(state.feed.stats.by_cat || {});
  el.pCats.innerHTML = cats
    .map(
      (c) =>
        `<button class="chip${state.profile.cats.includes(c) ? ' is-active' : ''}" type="button" data-pcat="${esc(c)}">${esc(c)}</button>`
    )
    .join('');

  if (profileIsEmpty(state.profile)) {
    el.profileSummary.textContent = '还没填画像：填任意一项就会开始匹配';
  } else {
    const parts = [
      state.profile.degree || '学校类型未填',
      state.profile.grade || '年级未填',
      state.profile.email ? `学校邮箱：${state.profile.email}` : '邮箱：不确定',
      state.profile.card ? `信用卡：${state.profile.card}` : '信用卡：不确定',
      state.profile.region || '地区未填',
      state.profile.cats.length ? `类别：${state.profile.cats.join('/')}` : '类别：不限',
    ];
    el.profileSummary.textContent = `画像：${parts.join(' · ')}`;
  }
}

/* ------------------------------------------------------------ 渲染：卡片 */

function verifyBadge(item) {
  const strength = item.evidence_strength || '';
  if (item.origin === 'api') {
    return `<span class="verify verify--api" title="服务端现场调用官方接口得到（证据 ${strength} 级）">官方接口抓取</span>`;
  }
  if (item.origin === 'parsed') {
    return `<span class="verify verify--parsed" title="服务端现场解析官方页面正文得到（证据 ${strength} 级）">页面解析</span>`;
  }
  if (/待核实/.test(item.status)) {
    return `<span class="verify verify--pending" title="人工录入但尚未核实">人工录入 · ${esc(item.status)}</span>`;
  }
  return `<span class="verify verify--ok" title="人工核实于 ${esc(item.verified_at)}，证据 ${esc(strength)} 级（来源页 + 原文摘录）">人工核实 · ${esc(item.status)}</span>`;
}

function evidenceHtml(item) {
  const ev = item.evidence;
  if (!ev) return '';
  const link = isHttp(ev.page_url)
    ? `<a href="${esc(ev.page_url)}" target="_blank" rel="noreferrer noopener">${esc(hostOf(ev.page_url))}</a>`
    : esc(ev.page_url);
  const level = item.evidence_strength || '—';
  const meta = [ev.http_status ? `HTTP ${ev.http_status}` : '', Number(ev.bytes) > 0 ? `${ev.bytes}B` : '字节未记录', ev.fetch_method || '']
    .filter(Boolean)
    .join(' · ');
  const head =
    ev.kind === 'manual'
      ? `人工核实于 ${esc(ev.verified_at || item.verified_at || '未记录')} · 来源 ${link}${meta ? ` · ${meta}` : ''}`
      : `${link}${meta ? ` · ${meta}` : ''}`;
  const excerpt = String(ev.excerpt || '').trim();
  const body = excerpt
    ? `<span>${esc(excerpt.slice(0, 80))}</span>`
    : `<span class="evidence--none">原文未取到（SPA/反爬），仅确认来源页可达${level === 'B' ? '，按 B 级（无摘录）记录' : ''}</span>`;
  return `<p class="evidence">取证（${esc(level)} 级${level === 'B' && !excerpt ? ' · 无摘录' : ''}）：${head}${body}</p>`;
}

function cardHtml(item, verdict) {
  const dl = deadlineInfo(item);
  const li = linkInfo(item);
  const dead = li.kind === 'dead';
  const cls = [
    'card',
    dl.kind === 'urgent' ? 'card--urgent' : '',
    dl.kind === 'expired' ? 'card--expired' : '',
    verdict && verdict.verdict === 'no' ? 'card--mismatch' : '',
    verdict && verdict.verdict === 'unknown' ? 'card--unknown' : '',
    dead ? 'card--dead' : '',
    item.stale ? 'card--stale' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const ctags = tagLabels(item, COND_GROUPS)
    .map(
      (t) =>
        `<button class="ctag${t.kind === 'text' ? ' ctag--text' : ''}${state.tags.has(t.key) ? ' is-on' : ''}" type="button" data-tag="${esc(t.key)}" title="${esc(t.why || (t.kind === 'text' ? '机器从条件原文抽取，可能不准' : '来自结构化字段'))}">${esc(t.label)}</button>`
    )
    .join('');

  const deadlineLine = item.deadline
    ? `<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 4.6V8l2.4 1.6" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
       <span class="deadline-date">截止 ${esc(item.deadline)}${item.deadline_tz === 'unknown' ? '（时区未标，以官方页为准）' : ''}</span>`
    : `<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5.4 8h5.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
       <span class="deadline-date">${esc(item.deadline_note || '官网未公布具体日期')}</span>`;

  const countCls =
    dl.kind === 'urgent'
      ? 'countdown countdown--urgent'
      : dl.kind === 'expired'
        ? 'countdown countdown--expired'
        : dl.kind === 'active'
          ? 'countdown countdown--normal'
          : 'countdown countdown--none';

  const riskRow = item.risk ? `<p class="risk-row"><b>风险</b><span>${esc(item.risk)}</span></p>` : '';

  const verdictRow =
    verdict && (verdict.blocks.length || verdict.unknowns.length)
      ? `${verdict.blocks.length ? `<p class="blockers"><b>不符合你的画像：</b>${verdict.blocks.map((b) => esc(b)).join('；')}</p>` : ''}${
          verdict.unknowns.length
            ? `<p class="blockers blockers--unknown"><b>未能判定：</b>${verdict.unknowns.map((b) => esc(b)).join('；')}</p>`
            : ''
        }`
      : '';

  const gradeRow =
    state.view === 'profile' && !profileIsEmpty(state.profile) && gradeNote(item, state.profile)
      ? `<p class="grade-note">${esc(gradeNote(item, state.profile))}</p>`
      : '';

  const deadBadge =
    li.kind === 'dead'
      ? `<span class="badge-dead" title="${esc(li.title)}">链接失效 ${esc(item.link_status.http_status || '')}</span>`
      : li.kind === 'recheck'
        ? `<span class="badge-recheck" title="${esc(li.title)}">链接复核中</span>`
        : li.kind === 'blocked'
          ? `<span class="badge-blocked" title="${esc(li.title)}">访问受限</span>`
          : li.kind === 'error'
            ? `<span class="badge-error" title="${esc(li.title)}">检测失败（未判死）</span>`
            : '';

  const expiredBadge = dl.kind === 'expired' ? `<span class="badge-expired">已结束</span>` : '';
  const entryBadge =
    item.listed && item.entry_note && item.entry_type !== 'hub'
      ? `<span class="badge-entry" title="${esc(item.entry_note)}">官方通知页 · 非报名入口</span>`
      : !item.listed && item.hidden_reason
        ? `<span class="badge-entry" title="${esc(item.hidden_reason)}">入口待补</span>`
        : '';

  const autoBadge =
    item.auto_check && item.auto_check.length
      ? `<span class="verify verify--auto" title="自动抓取复核于 ${esc(item.auto_check.map((a) => a.checked_at).join(' / '))}：${esc(item.auto_check.map((a) => a.excerpt).join(' | ').slice(0, 120))}">自动复核通过</span>`
      : '';

  const staleBadge = item.stale
    ? `<span class="badge-stale" title="${esc(item.stale_reason || '该来源本次抓取失败，展示上次成功数据')}">未更新（快照）</span>`
    : '';

  const expired = dl.kind === 'expired';
  // CTA 只说「点下去会发生什么」：按入口类型定，不按类目猜
  //   报名表 → 去报名；领取页 → 去领取；通知页 → 看通知（入口待补）；过期 → 已结束看公告
  const CTA_BY_ENTRY = {
    apply: '去报名',
    claim: '去领取',
    hub: '打开总入口',
    notice: '看通知（入口待补）',
    news: '看公告',
    faq: '看常见问题',
  };
  const ctaLabel = expired
    ? '已结束 · 看公告'
    : dead
      ? '链接可能失效'
      : !item.listed
        ? item.entry_type === 'notice' || item.entry_type === 'news'
          ? CTA_BY_ENTRY[item.entry_type]
          : '入口待补'
        : CTA_BY_ENTRY[item.entry_type] || '查看官方页';
  const ctaCls = expired || dead || !item.listed ? 'btn btn--ghost' : 'btn';

  const hubNote =
    item.entry_type === 'hub'
      ? `<p class="hub-note"><b>这是活动总入口</b>，具体活动在页内${
          item.related_ids && item.related_ids.length
            ? `；另 ${item.related_ids.length} 条同入口活动已并入本条：${(item.related_titles || item.related_ids)
                .map((t) => esc(String(t).slice(0, 22)))
                .join('、')}`
            : ''
        }</p>`
      : '';

  const entryNote =
    !item.listed && item.hidden_reason
      ? `<p class="entry-note"><b>入口待补</b>${esc(item.hidden_reason)}</p>`
      : item.entry_note && item.entry_type !== 'hub' && item.listed
        ? `<p class="entry-note entry-note--weak"><b>入口说明</b>${esc(item.entry_note)}</p>`
        : '';

  const priceRows =
    item.apple_prices && item.apple_prices.length
      ? `<div class="edu-price">
          <p class="edu-price-head">教育价对比（抓自 Apple 中国教育商店）</p>
          <ul>${item.apple_prices
            .map((g) => {
              const ex = (g.examples || [])
                .slice(0, 2)
                .map((e) => `${esc(e.name)} ¥${Number(e.edu).toLocaleString()}（原价 ¥${Number(e.norm).toLocaleString()}，省 ${Number(e.save).toLocaleString()}）`)
                .join('；');
              return `<li><b>${esc(g.label)}</b> 省 ${Number(g.min_save).toLocaleString()}–${Number(g.max_save).toLocaleString()} 元 · 共 ${g.matched} 款${
                ex ? `<span class="edu-price-ex">例：${ex}</span>` : ''
              }</li>`;
            })
            .join('')}</ul>
          ${item.edu_price_note ? `<p class="edu-price-foot">${esc(item.edu_price_note)}</p>` : ''}
          ${item.edu_auth ? `<p class="edu-price-foot">${esc(item.edu_auth)}</p>` : ''}
        </div>`
      : item.edu_price_note
        ? `<div class="edu-price">
            <p class="edu-price-head">教育价怎么算</p>
            <p class="edu-price-foot">${esc(item.edu_price_note)}</p>
            ${item.edu_auth ? `<p class="edu-price-foot">${esc(item.edu_auth)}</p>` : ''}
          </div>`
        : '';

  const eligibilityNote =
    item.eligibility_state === 'unparsed' && item.eligibility_note
      ? `<p class="elig-note"><b>资格未解析</b>${esc(item.eligibility_note)}</p>`
      : '';

  // 分步教程：按原文拆好的步骤直接渲染；「原文未给步骤」的条目不拆，保持原 howto 并标注
  const steps = Array.isArray(item.howto_steps) && item.howto_steps.length ? item.howto_steps : null;
  const howtoRow = steps
    ? `<div class="what-row what-row--steps"><span class="what-k">怎么领</span>
        <ol class="steps">${steps
          .map(
            (s) =>
              `<li><span class="step-body"><span class="step-stage">${esc(s.stage || '步骤')}</span><span class="step-text">${esc(
                s.text
              )}</span>${s.basis ? `<span class="step-basis" title="${esc(s.basis)}">原文依据</span>` : ''}</span></li>`
          )
          .join('')}</ol>
      </div>`
    : `<div class="what-row"><span class="what-k">怎么领</span><p class="what-v">${esc(item.howto || '—')}${
        item.howto_steps_status === 'not_splittable' ? '<span class="step-none">（原文未给步骤，未拆分）</span>' : ''
      }</p></div>`;

  return `<article class="${cls}">
    <div class="card-top">
      <span class="tag ${CAT_CLASS[item.cat] || 'tag--welfare'}">${esc(item.cat)}${item.subcat ? ` · ${esc(item.subcat)}` : ''}</span>
      ${verifyBadge(item)}
      ${autoBadge}
      ${staleBadge}
      ${expiredBadge}
      ${entryBadge}
      ${deadBadge}
    </div>
    <h3 class="card-title"><a href="${esc(item.url)}" target="_blank" rel="noreferrer noopener">${esc(item.name)}</a></h3>
    <p class="card-vendor">${esc(item.vendor)}${item.notes ? ' · ' + esc(String(item.notes).slice(0, 56)) : ''}</p>
    <div class="what">
      <div class="what-row"><span class="what-k">能得到什么</span><p class="what-v">${esc(item.gain || item.value)}</p></div>
      <div class="what-row"><span class="what-k">能用来做什么</span><p class="what-v">${esc(item.usage || '—')}</p></div>
      ${howtoRow}
    </div>
    <div class="card-deadline">${deadlineLine}<span class="${countCls}">${esc(dl.label)}</span></div>
    <ul class="card-tags">${ctags}</ul>
    ${verdictRow}
    ${gradeRow}
    ${hubNote}
    ${entryNote}
    ${priceRows}
    ${item.conditions ? `<p class="conds-block"><b>条件原文</b><br />${esc(item.conditions)}</p>` : ''}
    ${eligibilityNote}
    ${riskRow}
    ${evidenceHtml(item)}
    <div class="card-foot">
      <span class="source" title="${esc(item.source)}">来源：${esc(hostOf(item.source))}</span>
      <a class="${ctaCls}" href="${esc(item.url)}" target="_blank" rel="noreferrer noopener">${ctaLabel}
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3h7v7M13 3 6.5 9.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><path d="M11 11.5V13H3V5h1.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
      </a>
    </div>
  </article>`;
}

function groupCardHtml(group, rows) {
  const expanded = state.expanded.has(group.key);
  const first = rows[0].item;
  return `<article class="card group-card">
    <div class="card-top">
      <span class="tag ${CAT_CLASS[first.cat] || 'tag--welfare'}">同组折叠</span>
      <span class="verify verify--api" title="同一来源、同一领取动作的一组条目，未删数据">${rows.length} 条</span>
    </div>
    <h3 class="card-title">${esc(group.label)} ${rows.length} 个</h3>
    <p class="card-vendor">同一来源，各自独立报名/独立额度，逐条看才有意义（未合并、未删数据）</p>
    <div class="card-foot">
      <span class="source">收起时只占 1 张卡位</span>
      <button class="btn" type="button" data-expand="${esc(group.key)}">${expanded ? '收起' : `展开 ${rows.length} 条`}</button>
    </div>
  </article>`;
}

/* ------------------------------------------------------------ 渲染：列表 */

function rowBucket(item, dl) {
  if (dl.kind === 'expired') return 9;
  const urgent = dl.kind === 'urgent';
  if (item.executable && urgent) return 0;
  if (item.executable) return 1;
  if (urgent && item.eligibility_state === 'unparsed') return 2;
  return 3;
}

function visibleItems() {
  const f = state.feed;
  if (!f) return [];
  const q = state.q.trim().toLowerCase();
  const p = state.profile;
  const useProfile = state.view === 'profile' && !profileIsEmpty(p);

  const rows = [];
  for (const item of f.items) {
    const dl = deadlineInfo(item);

    if (!item.listed && !state.showHidden) continue;
    if (!state.showExpired && dl.kind === 'expired') continue;
    if (state.cats.size && !state.cats.has(item.cat)) continue;
    if (state.subcats.size && !state.subcats.has(item.subcat)) continue;
    if (state.tags.size) {
      const keys = new Set(item.tags.map((t) => t.key));
      let ok = true;
      for (const t of state.tags)
        if (!keys.has(t)) {
          ok = false;
          break;
        }
      if (!ok) continue;
    }
    if (q) {
      const hay = `${item.name} ${item.vendor} ${item.value} ${item.conditions} ${item.applicability} ${item.notes}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }

    const verdict = useProfile ? profileVerdict(item, p) : null;
    if (useProfile && state.hide && verdict.blocks.length) continue;

    rows.push({ item, dl, verdict });
  }

  rows.sort((a, b) => {
    const ab = a.verdict && a.verdict.verdict === 'no' ? 1 : 0;
    const bb = b.verdict && b.verdict.verdict === 'no' ? 1 : 0;
    if (ab !== bb) return ab - bb;
    const ak = rowBucket(a.item, a.dl);
    const bk = rowBucket(b.item, b.dl);
    if (ak !== bk) return ak - bk;
    const ad = a.dl.days == null ? 1e9 : a.dl.days;
    const bd = b.dl.days == null ? 1e9 : b.dl.days;
    return ad - bd;
  });

  return rows;
}

function renderList() {
  const rows = visibleItems();
  const groupsMeta = new Map((state.feed.stats && state.feed.stats.groups ? state.feed.stats.groups : []).map((g) => [g.key, g]));

  // 同组折叠：Devpost 27 / OpenRouter 18 默认合成 1 张组卡
  const order = [];
  const buckets = new Map();
  for (const r of rows) {
    const key = r.item.group_key;
    if (key) {
      if (!buckets.has(key)) {
        buckets.set(key, []);
        order.push({ key });
      }
      buckets.get(key).push(r);
    } else {
      order.push({ row: r });
    }
  }

  const html = [];
  for (const o of order) {
    if (o.row) {
      html.push(cardHtml(o.row.item, o.row.verdict));
      continue;
    }
    const groupRows = buckets.get(o.key);
    const meta = groupsMeta.get(o.key) || {
      key: o.key,
      label: o.key === 'openrouter' ? 'OpenRouter 免费模型' : o.key === 'devpost' ? 'Devpost 开放赛事' : o.key,
    };
    if (groupRows.length < 2) {
      html.push(cardHtml(groupRows[0].item, groupRows[0].verdict));
      continue;
    }
    html.push(groupCardHtml(meta, groupRows));
    if (state.expanded.has(o.key)) html.push(...groupRows.map((r) => cardHtml(r.item, r.verdict)));
  }

  el.grid.innerHTML = html.join('');
  el.empty.hidden = rows.length > 0;

  const total = state.feed.items.length;
  const listed = state.feed.items.filter((i) => i.listed).length;
  const filtered = rows.length;
  const parts = [`显示 <b>${filtered}</b> / ${total} 条（可上架 ${listed}）`];
  if (state.cats.size) parts.push(`类别：${[...state.cats].join('/')}`);
  if (state.subcats.size) parts.push(`二级：${[...state.subcats].join(' + ')}`);
  if (state.tags.size) parts.push(`标签：${[...state.tags].join(' + ')}`);
  if (state.q) parts.push(`关键词「${esc(state.q)}」`);
  if (state.view === 'profile' && !profileIsEmpty(state.profile)) {
    const yes = rows.filter((r) => r.verdict && r.verdict.verdict === 'yes').length;
    const no = rows.filter((r) => r.verdict && r.verdict.verdict === 'no').length;
    const unknown = rows.filter((r) => r.verdict && r.verdict.verdict === 'unknown').length;
    parts.push(`画像三桶：符合 ${yes} · 不符合 ${no} · 未能判定 ${unknown}`);
  }
  if (!state.showExpired) parts.push('已隐藏过期条目');
  if (!state.showHidden)
    parts.push(`已隐藏入口待补 ${state.feed.items.filter((i) => !i.listed).length} 条（通知/资讯页，不可直接报名）`);
  else parts.push(`含 ${state.feed.items.filter((i) => !i.listed).length} 条入口待补（不可直接报名）`);
  el.resultMeta.innerHTML = parts.join(' · ');
}

function renderAll() {
  renderStatus();
  renderCatChips();
  renderSubcatChips();
  renderTagFilters();
  renderProfileForm();
  renderList();
}

/* ------------------------------------------------------------ 事件 */

function persistProfile() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({ profile: state.profile, dim: state.dim, hide: state.hide }));
  } catch {
    /* 隐私模式下忽略 */
  }
}

function restoreProfile() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved.profile) state.profile = { ...state.profile, ...saved.profile, cats: saved.profile.cats || [] };
    if (typeof saved.dim === 'boolean') state.dim = saved.dim;
    if (typeof saved.hide === 'boolean') state.hide = saved.hide;
  } catch {
    /* 忽略损坏数据 */
  }
}

el.viewTabs.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-view]');
  if (!btn) return;
  state.view = btn.dataset.view;
  [...el.viewTabs.querySelectorAll('[data-view]')].forEach((b) => {
    const on = b === btn;
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-selected', String(on));
  });
  el.profilePanel.hidden = state.view !== 'profile';
  renderList();
});

el.catChips.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-cat]');
  if (!btn) return;
  const cat = btn.dataset.cat;
  if (!cat) state.cats.clear();
  else if (state.cats.has(cat)) state.cats.delete(cat);
  else state.cats.add(cat);
  // 二级分类是全局 15 值域，切换类别只重算计数；已选二级若在新范围内无条目则清掉，避免 0 条
  const stillHas = state.feed.items.some((i) => i.listed && state.cats.has(i.cat) && state.subcats.has(i.subcat));
  if (!stillHas) state.subcats.clear();
  renderCatChips();
  renderSubcatChips();
  renderList();
  updateFilterBadge();
});

el.subcatChips.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-subcat]');
  if (!btn) return;
  const s = btn.dataset.subcat;
  if (!s) state.subcats.clear();
  else if (state.subcats.has(s)) state.subcats.delete(s);
  else state.subcats.add(s);
  renderSubcatChips();
  renderList();
  updateFilterBadge();
});

function tagGroupOf(key) {
  const f = state.feed;
  if (!f) return '';
  for (const g of f.tag_catalog) {
    if (g.tags.some((t) => t.key === key)) return g.group;
  }
  return '';
}

function toggleTag(key) {
  const group = tagGroupOf(key);
  if (state.tags.has(key)) {
    state.tags.delete(key);
  } else {
    // 同一组标签互斥（「需学校邮箱」和「无需学校邮箱」不能同时选，否则必然 0 条）
    for (const k of [...state.tags]) {
      if (tagGroupOf(k) === group) state.tags.delete(k);
    }
    state.tags.add(key);
  }
  renderTagFilters();
  renderList();
  updateFilterBadge();
}

el.tagFilters.addEventListener('click', (e) => {
  const more = e.target.closest('[data-more]');
  if (more) {
    const g = more.dataset.more;
    if (state.moreGroups.has(g)) state.moreGroups.delete(g);
    else state.moreGroups.add(g);
    renderTagFilters();
    return;
  }
  const btn = e.target.closest('[data-tag]');
  if (btn) toggleTag(btn.dataset.tag);
});

el.grid.addEventListener('click', (e) => {
  const exp = e.target.closest('[data-expand]');
  if (exp) {
    const k = exp.dataset.expand;
    if (state.expanded.has(k)) state.expanded.delete(k);
    else state.expanded.add(k);
    renderList();
    return;
  }
  const btn = e.target.closest('[data-tag]');
  if (btn) {
    e.preventDefault();
    toggleTag(btn.dataset.tag);
    toast(`已按标签「${btn.textContent.trim()}」筛选`);
  }
});

el.searchInput.addEventListener('input', () => {
  state.q = el.searchInput.value;
  el.clearSearch.hidden = !state.q;
  renderList();
  updateFilterBadge();
});

el.clearSearch.addEventListener('click', () => {
  el.searchInput.value = '';
  state.q = '';
  el.clearSearch.hidden = true;
  renderList();
  updateFilterBadge();
});

function bindExpiredToggle() {
  document.querySelectorAll('[data-expired-toggle]').forEach((c) => {
    c.addEventListener('change', () => {
      state.showExpired = c.checked;
      document.querySelectorAll('[data-expired-toggle]').forEach((x) => {
        x.checked = c.checked;
      });
      renderList();
      updateFilterBadge();
    });
  });
}

el.showHidden.addEventListener('change', () => {
  state.showHidden = el.showHidden.checked;
  renderList();
  updateFilterBadge();
});

el.clearFilters.addEventListener('click', () => {
  state.cats.clear();
  state.subcats.clear();
  state.tags.clear();
  state.q = '';
  el.searchInput.value = '';
  el.clearSearch.hidden = true;
  renderCatChips();
  renderSubcatChips();
  renderTagFilters();
  renderList();
  updateFilterBadge();
});

el.resetFilter.addEventListener('click', () => {
  state.cats.clear();
  state.subcats.clear();
  state.tags.clear();
  state.q = '';
  el.searchInput.value = '';
  el.clearSearch.hidden = true;
  state.showExpired = true;
  el.showExpired.checked = true;
  renderCatChips();
  renderSubcatChips();
  renderTagFilters();
  renderList();
  updateFilterBadge();
});

el.profilePanel.addEventListener('change', (e) => {
  const map = { pDegree: 'degree', pGrade: 'grade', pEmail: 'email', pCard: 'card', pRegion: 'region' };
  const key = map[e.target.id];
  if (key) state.profile[key] = e.target.value;
  if (e.target.id === 'pDim') state.dim = e.target.checked;
  if (e.target.id === 'pHide') state.hide = e.target.checked;
  persistProfile();
  renderProfileForm();
  renderList();
});

el.pCats.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-pcat]');
  if (!btn) return;
  const c = btn.dataset.pcat;
  const arr = state.profile.cats;
  const i = arr.indexOf(c);
  if (i >= 0) arr.splice(i, 1);
  else arr.push(c);
  persistProfile();
  renderProfileForm();
  renderList();
});

/* 移动端筛选抽屉 */
function setDrawer(open) {
  state.drawerOpen = open;
  el.filtersPanel.classList.toggle('is-open', open);
  el.drawerMask.hidden = !open;
  document.body.classList.toggle('drawer-open', open);
}

el.openFilters.addEventListener('click', () => setDrawer(true));
el.closeFilters.addEventListener('click', () => setDrawer(false));
el.drawerMask.addEventListener('click', () => setDrawer(false));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.drawerOpen) setDrawer(false);
});

// 首屏压缩：来源明细（来源 chip + 数据/对账说明）默认收成一行，点「来源明细」展开全文；信息不删
el.statusbarToggle.addEventListener('click', () => {
  const open = !el.statusbar.classList.contains('is-open');
  el.statusbar.classList.toggle('is-open', open);
  el.statusbarToggle.setAttribute('aria-expanded', String(open));
  el.statusbarToggle.textContent = open ? '收起明细' : '来源明细';
});

// 首屏压缩：条件标签默认只露前面两组（桌面端全折），其余折进「更多条件」
el.moreTags.addEventListener('click', () => {
  const open = !el.filtersPanel.classList.contains('is-open-tags');
  el.filtersPanel.classList.toggle('is-open-tags', open);
  el.moreTags.setAttribute('aria-expanded', String(open));
  el.moreTags.firstChild.textContent = open ? '收起条件' : '更多条件';
  updateMoreTags();
});

function updateMoreTags() {
  const open = el.filtersPanel.classList.contains('is-open-tags');
  const groups = [...el.tagFilters.querySelectorAll('.tag-group')];
  // 折叠状态下被 CSS 隐藏的组数（桌面全折、手机留两组，同一套逻辑读数）
  const folded = groups.filter((g) => getComputedStyle(g).display === 'none').length;
  el.moreTags.hidden = !open && folded === 0;
  el.moreTagsCount.textContent = open || folded === 0 ? '' : `（${folded} 组）`;
}

el.reloadBtn.addEventListener('click', async () => {
  el.reloadBtn.disabled = true;
  try {
    await loadFeed(true);
    toast('已重新抓取各来源');
  } catch (err) {
    toast(`重新抓取失败：${err.message}`);
  } finally {
    el.reloadBtn.disabled = false;
  }
});

/* ------------------------------------------------------------ 取数 */

async function loadFeed(force) {
  const res = await fetch(`/api/feed${force ? '?refresh=1' : ''}`, { cache: 'no-store' });
  const data = await res.json();
  if (!data || !Array.isArray(data.items)) throw new Error(data && data.error ? data.error : '返回结构异常');
  state.feed = data;
  renderAll();
}

restoreProfile();
bindExpiredToggle();
el.profilePanel.hidden = state.view !== 'profile';
loadFeed(false).catch((err) => {
  el.grid.innerHTML = '';
  el.empty.hidden = false;
  el.resultMeta.textContent = '数据暂时取不到（接口未响应），不是没有符合条件的条目。请稍后点「重新抓取」。';
  console.error('[feed] 加载失败', err);
  el.staleBanner.hidden = false;
  el.staleBanner.textContent = '⚠ 数据可能未更新：接口请求失败，请稍后点「重新抓取」。页面不会显示空列表或假数据。';
});
