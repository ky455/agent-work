'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const SOURCE_URL = 'https://devpost.com/api/hackathons';
const TTL_MS = 45 * 60 * 1000; // 进程内存缓存 45 分钟
const PORT = Number(process.env.PORT || 8000);
const HOST = '0.0.0.0';

// 启动即读入页面；缺失则直接抛错退出，避免"起来了但页面 500"
const INDEX_HTML = fs.readFileSync(path.join(__dirname, 'public', 'index.html'));

/** @type {{ fetchedAtMs: number, items: any[], totalCount: number|null } | null} */
let cache = null;
let hits = 0;
let misses = 0;

function stripTags(value) {
  return typeof value === 'string' ? value.replace(/<[^>]*>/g, '').trim() : '';
}

function normalize(item) {
  return {
    id: item.id,
    title: stripTags(item.title),
    url: item.url,
    open_state: item.open_state,
    organization: item.organization_name,
    location: item.displayed_location && item.displayed_location.location,
    submission_period: item.submission_period_dates,
    time_left: item.time_left_to_submission,
    prize: stripTags(item.prize_amount),
    themes: Array.isArray(item.themes) ? item.themes.map((t) => t.name) : [],
  };
}

async function fetchUpstream() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(SOURCE_URL, {
      signal: controller.signal,
      headers: {
        accept: 'application/json',
        'user-agent': 'Mozilla/5.0 (compatible; campus-benefits-radar-functionweb/0.1)',
      },
    });
    if (!res.ok) throw new Error(`upstream HTTP ${res.status}`);
    const json = await res.json();
    const list = Array.isArray(json.hackathons) ? json.hackathons : [];
    if (list.length === 0) throw new Error('upstream returned 0 hackathons');
    return {
      fetchedAtMs: Date.now(),
      items: list.map(normalize),
      totalCount: json.meta && typeof json.meta.total_count === 'number' ? json.meta.total_count : null,
    };
  } finally {
    clearTimeout(timer);
  }
}

function buildPayload(hit, stale, errorText) {
  const now = Date.now();
  const payload = {
    ok: true,
    source_url: SOURCE_URL,
    fetched_at: new Date(cache.fetchedAtMs).toISOString(),
    served_at: new Date(now).toISOString(),
    cache: {
      hit,
      stale,
      age_seconds: Math.round((now - cache.fetchedAtMs) / 1000),
      ttl_seconds: TTL_MS / 1000,
      hits,
      misses,
    },
    count: cache.items.length,
    total_count: cache.totalCount,
    items: cache.items,
  };
  if (errorText) payload.error = errorText;
  return payload;
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
  });
  res.end(body);
}

async function handleBenefits(req, res) {
  const fresh = Boolean(cache && Date.now() - cache.fetchedAtMs < TTL_MS);
  let errorText = null;

  if (!fresh) {
    misses += 1;
    try {
      cache = await fetchUpstream();
      console.log(`[benefits] MISS 抓取成功 count=${cache.items.length}`);
    } catch (err) {
      errorText = String((err && err.message) || err);
      console.log(`[benefits] 抓取失败: ${errorText}`);
      if (!cache) {
        sendJson(res, 502, {
          ok: false,
          source_url: SOURCE_URL,
          served_at: new Date().toISOString(),
          error: errorText,
          hint: '服务端无法访问 Devpost 接口',
        });
        return;
      }
    }
  } else {
    hits += 1;
    console.log(`[benefits] HIT 命中缓存 age=${Math.round((Date.now() - cache.fetchedAtMs) / 1000)}s`);
  }

  const payload = buildPayload(fresh, !!errorText, errorText);
  console.log(`[benefits] 响应 count=${payload.count} cache.hit=${payload.cache.hit} served_at=${payload.served_at}`);
  sendJson(res, 200, payload);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (url.pathname === '/api/benefits') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' });
      res.end();
      return;
    }
    handleBenefits(req, res).catch((err) => {
      console.error('[benefits] 未处理异常', err);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: String(err && err.message) });
      else res.end();
    });
    return;
  }

  if (url.pathname === '/' || url.pathname === '/index.html') {
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(req.method === 'HEAD' ? undefined : INDEX_HTML);
    return;
  }

  sendJson(res, 404, { ok: false, error: 'not found', path: url.pathname });
});

server.listen(PORT, HOST, () => {
  console.log(`[server] listening on http://${HOST}:${PORT} (cache ttl ${TTL_MS / 60000}min)`);
});

process.on('SIGTERM', () => {
  console.log('[server] SIGTERM, closing');
  server.close(() => process.exit(0));
});
