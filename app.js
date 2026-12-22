/* ============================================================
 * 校园福利雷达 · 示例数据
 * 正式替换时：把 deadline 写成 'YYYY-MM-DD'，其余字段保持同样结构即可。
 * 演示版本用「今天 + N 天」生成截止日期，保证任何时候打开都能看到到期提醒。
 * ============================================================ */

function daysFromNow(n) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + n);
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}

const BENEFITS = [
  {
    id: 'jd-campus-card',
    name: '京东校园学生专享 · 200 元京东卡',
    category: '学生福利',
    value: '200 元京东卡',
    deadline: daysFromNow(4),
    conditions: ['专科可报', '需学信网在籍验证'],
    verified: true,
    source: '京东校园官网',
    link: '#'
  },
  {
    id: 'trae-student-credits',
    name: 'TRAE 学生认证 · 2000 积分补贴',
    category: 'AI额度',
    value: '2000 积分',
    deadline: daysFromNow(55),
    conditions: ['需学生认证', '学信网在籍'],
    verified: true,
    source: 'TRAE 学生认证页',
    link: '#'
  },
  {
    id: 'kimi-campus-pro',
    name: 'Kimi 校园计划 · 免费 Pro 会员',
    category: 'AI额度',
    value: '免费 1 年 Pro',
    deadline: daysFromNow(6),
    conditions: ['需学校邮箱', '大专及以上'],
    verified: true,
    source: 'Kimi 官网校园计划',
    link: '#'
  },
  {
    id: 'bytedance-open-day',
    name: '字节跳动校园开放日（北京）',
    category: '校园活动',
    value: '免费参访 + 简历门诊',
    deadline: daysFromNow(2),
    conditions: ['本科及以上', '需提前报名'],
    verified: true,
    source: '字节跳动校园招聘公众号',
    link: '#'
  },
  {
    id: 'adobe-student',
    name: 'Adobe Creative Cloud 学生版折扣',
    category: '学生福利',
    value: '首年 4 折',
    deadline: daysFromNow(20),
    conditions: ['需 .edu 邮箱', '本科及以上'],
    verified: true,
    source: 'Adobe 中国官网',
    link: '#'
  },
  {
    id: 'aliyun-compute-coupon',
    name: '阿里云高校计划 · 学生算力券',
    category: 'AI额度',
    value: '500 元算力券',
    deadline: daysFromNow(7),
    conditions: ['需实名认证', '限高校在读'],
    verified: false,
    source: '阿里云高校计划',
    link: '#'
  },
  {
    id: 'cumcm-registration',
    name: '全国大学生数学建模竞赛 校赛报名',
    category: '校园活动',
    value: '国赛推荐资格',
    deadline: daysFromNow(13),
    conditions: ['3 人组队', '本校在读'],
    verified: false,
    source: '学校教务处通知',
    link: '#'
  },
  {
    id: 'cmcc-campus-data',
    name: '中国移动动感地带 · 100GB 校园流量包',
    category: '学生福利',
    value: '100GB 校园流量',
    deadline: daysFromNow(28),
    conditions: ['需校园套餐', '限 25 岁以下'],
    verified: true,
    source: '中国移动 App',
    link: '#'
  },
  {
    id: 'campus-singer-ticket',
    name: '校园歌手大赛 · 决赛夜门票',
    category: '校园活动',
    value: '免费门票 200 张',
    deadline: daysFromNow(40),
    conditions: ['全校学生', '需校园卡'],
    verified: true,
    source: '校学生会公众号',
    link: '#'
  }
];

/* ============================================================
 * 工具函数
 * ============================================================ */

const CATEGORY_CLASS = {
  学生福利: 'tag--welfare',
  AI额度: 'tag--ai',
  校园活动: 'tag--event'
};

const ICON = {
  check:
    '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.4 8.4 6.4 11.4 12.6 4.9" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  pending:
    '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-dasharray="2 2"/><circle cx="8" cy="8" r="1.6" fill="currentColor"/></svg>',
  clock:
    '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 4.8V8l2.2 1.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>',
  bolt:
    '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M9.1 1.3 3.6 9h3.1l-1 5.7L11.6 7H8.4l.7-5.7Z"/></svg>',
  arrow:
    '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h9.4M8.8 4.2 12.6 8l-3.8 3.8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>'
};

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, (ch) => {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
  });
}

function parseDate(dateString) {
  const [year, month, day] = dateString.split('-').map(Number);
  return new Date(year, month - 1, day);
}

function daysUntil(dateString) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.round((parseDate(dateString) - today) / 86400000);
}

function formatDate(dateString) {
  return dateString.replaceAll('-', '.');
}

/* ============================================================
 * 状态与渲染
 * ============================================================ */

const state = {
  category: 'all',
  keyword: ''
};

const grid = document.getElementById('cardGrid');
const emptyState = document.getElementById('emptyState');
const resultMeta = document.getElementById('resultMeta');
const chips = document.getElementById('chips');
const searchInput = document.getElementById('searchInput');
const clearSearch = document.getElementById('clearSearch');
const resetFilter = document.getElementById('resetFilter');
const toast = document.getElementById('toast');

let toastTimer = null;

function getUrgentCount(list) {
  return list.filter((item) => {
    const days = daysUntil(item.deadline);
    return days >= 0 && days <= 7;
  }).length;
}

function renderStats() {
  const stats = {
    total: BENEFITS.length,
    urgent: getUrgentCount(BENEFITS),
    verified: BENEFITS.filter((item) => item.verified).length
  };

  Object.entries(stats).forEach(([key, value]) => {
    const el = document.querySelector(`[data-stat="${key}"]`);
    if (el) el.textContent = value;
  });
}

function cardHTML(item, index) {
  const days = daysUntil(item.deadline);
  const isExpired = days < 0;
  const isUrgent = !isExpired && days <= 7;

  const countdownText = isExpired
    ? '已结束'
    : days === 0
      ? '今天截止'
      : `剩 ${days} 天`;
  const countdownClass = isExpired
    ? 'countdown--expired'
    : isUrgent
      ? 'countdown--urgent'
      : 'countdown--normal';

  const tagClass = CATEGORY_CLASS[item.category] || '';

  return `
    <article class="card${isUrgent ? ' card--urgent' : ''}${isExpired ? ' card--expired' : ''}" style="--i:${Math.min(index, 6)}">
      <div class="card-top">
        <span class="tag ${tagClass}">${escapeHTML(item.category)}</span>
        <span class="verify ${item.verified ? 'verify--ok' : 'verify--pending'}">
          ${item.verified ? ICON.check : ICON.pending}${item.verified ? '已核实' : '待核实'}
        </span>
      </div>
      ${isUrgent ? `<p class="urgent-flag">${ICON.bolt}<span>即将到期 · ${days === 0 ? '今天截止' : `只剩 ${days} 天`}</span></p>` : ''}
      <h3 class="card-title">${escapeHTML(item.name)}</h3>
      <p class="card-value"><span class="value-label">价值</span>${escapeHTML(item.value)}</p>
      <div class="card-deadline">
        ${ICON.clock}
        <span class="deadline-date">截止 ${formatDate(item.deadline)}</span>
        <span class="countdown ${countdownClass}">${countdownText}</span>
      </div>
      <ul class="conds">
        ${item.conditions.map((condition) => `<li>${escapeHTML(condition)}</li>`).join('')}
      </ul>
      <div class="card-foot">
        <span class="source" title="来源：${escapeHTML(item.source)}">来源 · ${escapeHTML(item.source)}</span>
        <a class="btn" href="${escapeHTML(item.link || '#')}">去领取${ICON.arrow}</a>
      </div>
    </article>
  `;
}

function getFilteredBenefits() {
  const keyword = state.keyword.trim().toLowerCase();

  return BENEFITS.filter((item) => {
    const matchCategory = state.category === 'all' || item.category === state.category;
    if (!matchCategory) return false;
    if (!keyword) return true;

    const haystack = [item.name, item.value, item.category, item.source, ...item.conditions]
      .join(' ')
      .toLowerCase();

    return haystack.includes(keyword);
  });
}

function updateMeta(filtered) {
  const parts = [`共 <b>${filtered.length}</b> 条`];

  if (state.category !== 'all' || state.keyword.trim()) {
    parts.push(`已从 ${BENEFITS.length} 条中筛选`);
  }

  const urgent = getUrgentCount(filtered);
  if (urgent > 0) {
    parts.push(`<b>${urgent}</b> 条 7 天内到期`);
  }

  resultMeta.innerHTML = parts.join(' · ');
}

function render({ animate = false } = {}) {
  const filtered = getFilteredBenefits();

  grid.innerHTML = filtered.map(cardHTML).join('');
  grid.hidden = filtered.length === 0;
  emptyState.hidden = filtered.length !== 0;
  updateMeta(filtered);

  if (animate) {
    grid.classList.add('grid--enter');
    window.setTimeout(() => grid.classList.remove('grid--enter'), 900);
  }
}

/* ============================================================
 * 交互
 * ============================================================ */

chips.addEventListener('click', (event) => {
  const chip = event.target.closest('.chip');
  if (!chip) return;

  state.category = chip.dataset.category;
  chips.querySelectorAll('.chip').forEach((btn) => {
    const active = btn === chip;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  render();
});

searchInput.addEventListener('input', () => {
  state.keyword = searchInput.value;
  clearSearch.hidden = searchInput.value.length === 0;
  render();
});

searchInput.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    searchInput.value = '';
    state.keyword = '';
    clearSearch.hidden = true;
    render();
  }
});

clearSearch.addEventListener('click', () => {
  searchInput.value = '';
  state.keyword = '';
  clearSearch.hidden = true;
  searchInput.focus();
  render();
});

resetFilter.addEventListener('click', () => {
  state.category = 'all';
  state.keyword = '';
  searchInput.value = '';
  clearSearch.hidden = true;
  chips.querySelectorAll('.chip').forEach((btn) => {
    const active = btn.dataset.category === 'all';
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
  render();
  searchInput.focus();
});

grid.addEventListener('click', (event) => {
  const button = event.target.closest('a.btn');
  if (!button) return;

  event.preventDefault();
  showToast('示例数据：正式版这里会跳转到官方领取页');

  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove('is-show'), 2200);
});

function showToast(message) {
  toast.textContent = message;
  // 强制重启动画，连续点击也能正常提示
  void toast.offsetWidth;
  toast.classList.add('is-show');
}

/* ---------- 启动 ---------- */

renderStats();
render({ animate: true });
