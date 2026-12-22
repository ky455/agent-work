'use strict';

const STORE_KEY = 'campus-radar-profile-v1';

const CAT_CLASS = {
  比赛: 'tag--contest',
  学生福利: 'tag--welfare',
  AI额度: 'tag--ai',
  校园活动: 'tag--event',
};

const COND_GROUPS = ['身份', '学历', '邮箱', '绑卡', '地区', '参与方式'];

const state = {
  feed: null,
  view: 'tag',
  cats: new Set(),
  tags: new Set(),
  q: '',
  showExpired: false,
  profile: { degree: '', grade: '', email: '', card: '', region: '', cats: [] },
  dim: true,
  hide: false,
};

const el = {
  sourceChips: document.getElementById('sourceChips'),
  dataStamp: document.getElementById('dataStamp'),
  staleBanner: document.getElementById('staleBanner'),
  reloadBtn: document.getElementById('reloadBtn'),
  viewTabs: document.getElementById('viewTabs'),
  profilePanel: document.getElementById('profilePanel'),
  pCats: document.getElementById('pCats'),
  profileSummary: document.getElementById('profileSummary'),
  catChips: document.getElementById('catChips'),
  tagFilters: document.getElementById('tagFilters'),
  searchInput: document.getElementById('searchInput'),
  clearSearch: document.getElementById('clearSearch'),
  showExpired: document.getElementById('showExpired'),
  clearFilters: document.getElementById('clearFilters'),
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

let toastTimer = null;
function toast(msg) {
  el.toast.textContent = msg;
  el.toast.classList.add('is-show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.remove('is-show'), 2600);
}

/** 截止时间按本地时钟实时计算：<0 过期；<=7 即将到期 */
function deadlineInfo(item) {
  if (!item.deadline) {
    return { days: null, kind: item.deadline_state === 'undecided' ? 'undecided' : 'standing', label: item.deadline_state === 'undecided' ? '时间未定' : '常设' };
  }
  const end = Date.parse(`${item.deadline}T23:59:59+08:00`);
  if (Number.isNaN(end)) return { days: null, kind: 'undecided', label: '时间未定' };
  const days = Math.ceil((end - Date.now()) / 86400000);
  if (days < 0) return { days, kind: 'expired', label: `已过期 ${Math.abs(days)} 天` };
  if (days === 0) return { days, kind: 'urgent', label: '今天截止' };
  if (days <= 7) return { days, kind: 'urgent', label: `剩 ${days} 天` };
  return { days, kind: 'active', label: `剩 ${days} 天` };
}

function tagLabels(item, groups) {
  return item.tags.filter((t) => groups.includes(t.group));
}

function hasTag(item, key) {
  return item.tags.some((t) => t.key === key);
}

/* ------------------------------------------------------------ 画像匹配 */

function blockersFor(item, p) {
  const out = [];
  const notInSchool = p.degree === '非在校' || p.grade === '已毕业';

  if (p.degree === '专科' && item.undergrad_only === true) out.push('该条目标注仅本科及以上可报，你是专科');
  if (notInSchool && item.need_student === true) out.push('该条目需要在校学生身份');
  if (p.email === '无' && item.need_email === true) out.push('需要学校邮箱，你目前没有');
  if (p.card === '无' && item.need_card === true) out.push('需要信用卡／外币卡，你目前没有');
  if (p.region === '中国大陆' && hasTag(item, 'region-not-cn')) out.push('该条目在中国大陆不适用');
  if (p.cats.length && !p.cats.includes(item.cat)) out.push(`类别不在你勾选的「${p.cats.join(' / ')}」内`);

  return out;
}

function profileIsEmpty(p) {
  return !p.degree && !p.grade && !p.email && !p.card && !p.region && p.cats.length === 0;
}

/* ------------------------------------------------------------ 渲染：状态 */

function renderStatus() {
  const f = state.feed;
  if (!f) return;

  el.sourceChips.innerHTML = f.sources
    .map((s) => {
      const cls = s.status === 'failed' ? 'source-chip is-failed' : 'source-chip';
      const title = s.status === 'failed' ? `抓取失败：${esc(s.error)}` : esc(s.note || '');
      const txt = s.status === 'failed' ? '抓取失败' : `${s.count} 条`;
      return `<span class="${cls}" title="${title}"><i></i>${esc(s.name)}<small>${txt}</small></span>`;
    })
    .join('');

  const okSources = f.sources.filter((s) => s.status === 'ok').length;
  const gen = new Date(f.generated_at);
  const ageMin = Math.max(0, Math.round((Date.now() - gen.getTime()) / 60000));
  const mr = f.merge_report || {};
  const lc = f.link_check || {};
  const auditIssues = (f.audit && f.audit.issues) || [];
  const sharedTip = (lc.shared_detail || [])
    .map((s) => `${s.ids.length} 条共用：${s.url}`)
    .join('\n');
  el.dataStamp.innerHTML =
    `数据生成 ${gen.toLocaleString('zh-CN', { hour12: false })}（${ageMin} 分钟前）· ` +
    `${okSources}/${f.sources.length} 个来源正常 · 缓存 TTL ${Math.round(f.cache.ttl_seconds / 60)} 分钟` +
    `<br /><span class="recon" title="${esc(sharedTip || '没有共用链接')}">对账：${esc(mr.identity || '—')}；链接检查覆盖 ${lc.checked}/${lc.unique_urls} 个唯一链接` +
    `（${lc.shared_items} 条与其他条目共用同一领取页）${lc.unverified ? `，${lc.unverified} 个待查` : ''}` +
    `${auditIssues.length ? ` · <span class="recon-warn">标签回扫发现 ${auditIssues.length} 处矛盾</span>` : ' · 标签回扫 0 处矛盾'}</span>`;

  if (f.stale) {
    el.staleBanner.hidden = false;
    el.staleBanner.textContent = `⚠ 数据可能未更新：${f.stale_reason}`;
  } else {
    el.staleBanner.hidden = true;
  }

  const items = f.items;
  const urgent = items.filter((i) => deadlineInfo(i).kind === 'urgent').length;
  const dead = items.filter((i) => i.link_status && i.link_status.state === 'dead').length;
  const verified = items.filter(
    (i) => i.origin === 'api' || (i.origin === 'manual' && /已核实|多源一致/.test(i.status || ''))
  ).length;
  document.querySelector('[data-stat="total"]').textContent = String(items.length);
  document.querySelector('[data-stat="urgent"]').textContent = String(urgent);
  document.querySelector('[data-stat="verified"]').textContent = String(verified);
  document.querySelector('[data-stat="dead"]').textContent = String(dead);

  el.footStats.textContent =
    `当前 ${items.length} 条 · 三要素齐全 ${items.length - (f.stats.missing_detail || 0)}/${items.length} · ` +
    `7 天内到期 ${f.stats.urgent} 条 · 已过期 ${f.stats.expired} 条 · 链接失效 ${f.stats.dead_links} 条 · ` +
    `合并去重 ${(mr.merged || []).length} 条 · 最近抓取 ${f.generated_at}`;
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

function renderTagFilters() {
  el.tagFilters.innerHTML = state.feed.tag_catalog
    .filter((g) => COND_GROUPS.includes(g.group))
    .map(
      (g) =>
        `<div class="tag-group"><span class="tag-group-name">${esc(g.group)}</span><div class="tag-list">` +
        g.tags
          .map(
            (t) =>
              `<button class="tagbtn${state.tags.has(t.key) ? ' is-active' : ''}" type="button" data-tag="${esc(t.key)}" title="${t.kind === 'text' ? '机器从条件文案抽取，可能不准' : '来自结构化字段'}">${esc(t.label)}<i>${t.count}</i></button>`
          )
          .join('') +
        '</div></div>'
    )
    .join('');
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
  if (item.origin === 'api') {
    return '<span class="verify verify--api" title="服务端现场调用官方接口得到，非人工录入">官方接口抓取</span>';
  }
  if (item.origin === 'parsed') {
    return '<span class="verify verify--parsed" title="服务端现场解析官方页面正文得到">页面解析</span>';
  }
  if (/待核实/.test(item.status)) {
    return `<span class="verify verify--pending" title="人工录入但尚未核实">人工录入 · ${esc(item.status)}</span>`;
  }
  return `<span class="verify verify--ok" title="人工录入并已核实，核验日期 ${esc(item.verified_at)}">人工核实 · ${esc(item.status)}</span>`;
}

function cardHtml(item, blockers) {
  const dl = deadlineInfo(item);
  const dead = item.link_status && item.link_status.state === 'dead';
  const cls = [
    'card',
    dl.kind === 'urgent' ? 'card--urgent' : '',
    dl.kind === 'expired' ? 'card--expired' : '',
    blockers && blockers.length ? 'card--mismatch' : '',
    dead ? 'card--dead' : '',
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
       <span class="deadline-date">截止 ${esc(item.deadline)}</span>`
    : `<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M5.4 8h5.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
       <span class="deadline-date">${esc(item.deadline_note || '无固定截止')}</span>`;

  const countCls =
    dl.kind === 'urgent' ? 'countdown countdown--urgent' : dl.kind === 'expired' ? 'countdown countdown--expired' : dl.kind === 'active' ? 'countdown countdown--normal' : 'countdown countdown--none';

  const riskRow = item.risk
    ? `<p class="risk-row"><b>风险</b><span>${esc(item.risk)}</span></p>`
    : '';

  const blockerRow =
    blockers && blockers.length
      ? `<p class="blockers"><b>不符合你的画像：</b>${blockers.map((b) => esc(b)).join('；')}</p>`
      : '';

  const evidence = item.evidence
    ? `<p class="evidence">取证：${esc(item.evidence.page_url)}${item.evidence.http_status ? ' · HTTP ' + item.evidence.http_status : ''}${item.evidence.bytes ? ' · ' + item.evidence.bytes + 'B' : ''} <span>${esc(String(item.evidence.excerpt || '').slice(0, 70))}</span></p>`
    : '';

  const deadBadge = dead
    ? `<span class="badge-dead" title="链接健康检查返回 HTTP ${esc(item.link_status.http_status)}">链接失效 ${esc(item.link_status.http_status || '')}</span>`
    : '';

  const autoBadge =
    item.auto_check && item.auto_check.length
      ? `<span class="verify verify--auto" title="自动抓取复核于 ${esc(item.auto_check.map((a) => a.checked_at).join(' / '))}：${esc(item.auto_check.map((a) => a.excerpt).join(' | ').slice(0, 120))}">自动复核通过</span>`
      : '';

  const ctaLabel = dead ? '链接可能失效' : '去领取';
  const ctaCls = dead ? 'btn btn--ghost' : 'btn';

  return `<article class="${cls}">
    <div class="card-top">
      <span class="tag ${CAT_CLASS[item.cat] || 'tag--welfare'}">${esc(item.cat)}</span>
      ${verifyBadge(item)}
      ${autoBadge}
      ${deadBadge}
    </div>
    <h3 class="card-title"><a href="${esc(item.url)}" target="_blank" rel="noreferrer noopener">${esc(item.name)}</a></h3>
    <p class="card-vendor">${esc(item.vendor)}${item.notes ? ' · ' + esc(String(item.notes).slice(0, 56)) : ''}</p>
    <div class="what">
      <div class="what-row"><span class="what-k">能得到什么</span><p class="what-v">${esc(item.gain || item.value)}</p></div>
      <div class="what-row"><span class="what-k">能用来做什么</span><p class="what-v">${esc(item.usage || '—')}</p></div>
      <div class="what-row"><span class="what-k">怎么领</span><p class="what-v">${esc(item.howto || '—')}</p></div>
    </div>
    <div class="card-deadline">${deadlineLine}<span class="${countCls}">${esc(dl.label)}</span></div>
    <ul class="card-tags">${ctags}</ul>
    ${blockerRow}
    ${item.conditions ? `<p class="conds-block"><b>条件原文</b><br />${esc(item.conditions)}</p>` : ''}
    ${riskRow}
    ${evidence}
    <div class="card-foot">
      <span class="source" title="${esc(item.source)}">来源：${esc(hostOf(item.source))}</span>
      <a class="${ctaCls}" href="${esc(item.url)}" target="_blank" rel="noreferrer noopener">${ctaLabel}
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3h7v7M13 3 6.5 9.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><path d="M11 11.5V13H3V5h1.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
      </a>
    </div>
  </article>`;
}

/* ------------------------------------------------------------ 渲染：列表 */

function visibleItems() {
  const f = state.feed;
  if (!f) return [];
  const q = state.q.trim().toLowerCase();
  const p = state.profile;
  const useProfile = state.view === 'profile' && !profileIsEmpty(p);

  const rows = [];
  for (const item of f.items) {
    const dl = deadlineInfo(item);

    if (!state.showExpired && dl.kind === 'expired') continue;
    if (state.cats.size && !state.cats.has(item.cat)) continue;
    if (state.tags.size) {
      const keys = new Set(item.tags.map((t) => t.key));
      let ok = true;
      for (const t of state.tags) if (!keys.has(t)) { ok = false; break; }
      if (!ok) continue;
    }
    if (q) {
      const hay = `${item.name} ${item.vendor} ${item.value} ${item.conditions} ${item.applicability} ${item.notes}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }

    const blockers = useProfile ? blockersFor(item, p) : [];
    if (useProfile && state.hide && blockers.length) continue;

    rows.push({ item, dl, blockers });
  }

  rows.sort((a, b) => {
    const am = a.blockers.length ? 1 : 0;
    const bm = b.blockers.length ? 1 : 0;
    if (am !== bm) return am - bm;
    const ae = a.dl.kind === 'expired' ? 1 : 0;
    const be = b.dl.kind === 'expired' ? 1 : 0;
    if (ae !== be) return ae - be;
    const au = a.dl.kind === 'urgent' ? 0 : 1;
    const bu = b.dl.kind === 'urgent' ? 0 : 1;
    if (au !== bu) return au - bu;
    const ad = a.item.days_left == null ? 1e9 : a.item.days_left;
    const bd = b.item.days_left == null ? 1e9 : b.item.days_left;
    return ad - bd;
  });

  return rows;
}

function renderList() {
  const rows = visibleItems();
  el.grid.innerHTML = rows.map((r) => cardHtml(r.item, r.blockers)).join('');
  el.empty.hidden = rows.length > 0;

  const total = state.feed.items.length;
  const filtered = rows.length;
  const parts = [`显示 <b>${filtered}</b> / ${total} 条`];
  if (state.cats.size) parts.push(`类别：${[...state.cats].join('/')}`);
  if (state.tags.size) parts.push(`标签：${[...state.tags].join(' + ')}`);
  if (state.q) parts.push(`关键词「${esc(state.q)}」`);
  if (state.view === 'profile' && !profileIsEmpty(state.profile)) {
    const mism = rows.filter((r) => r.blockers.length).length;
    parts.push(`画像匹配：符合 ${filtered - mism} 条，不符合 ${mism} 条`);
  }
  if (!state.showExpired) parts.push('已隐藏过期条目');
  el.resultMeta.innerHTML = parts.join(' · ');
}

function renderAll() {
  renderStatus();
  renderCatChips();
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
  renderCatChips();
  renderList();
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
}

el.tagFilters.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-tag]');
  if (btn) toggleTag(btn.dataset.tag);
});

el.grid.addEventListener('click', (e) => {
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
});

el.clearSearch.addEventListener('click', () => {
  el.searchInput.value = '';
  state.q = '';
  el.clearSearch.hidden = true;
  renderList();
});

el.showExpired.addEventListener('change', () => {
  state.showExpired = el.showExpired.checked;
  renderList();
});

el.clearFilters.addEventListener('click', () => {
  state.cats.clear();
  state.tags.clear();
  state.q = '';
  el.searchInput.value = '';
  el.clearSearch.hidden = true;
  renderCatChips();
  renderTagFilters();
  renderList();
});

el.resetFilter.addEventListener('click', () => {
  state.cats.clear();
  state.tags.clear();
  state.q = '';
  el.searchInput.value = '';
  el.clearSearch.hidden = true;
  state.showExpired = true;
  el.showExpired.checked = true;
  renderCatChips();
  renderTagFilters();
  renderList();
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
el.profilePanel.hidden = state.view !== 'profile';
loadFeed(false).catch((err) => {
  el.grid.innerHTML = '';
  el.empty.hidden = false;
  el.resultMeta.textContent = `数据加载失败：${err.message}`;
  el.staleBanner.hidden = false;
  el.staleBanner.textContent = '⚠ 数据可能未更新：接口请求失败，请稍后点「重新抓取」。页面不会显示空列表或假数据。';
});
