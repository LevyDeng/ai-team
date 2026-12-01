// Minimal PWA Service Worker for AI Team mobile web.
// Network-first for shell & static assets; never caches /api/* or WebSocket traffic.
const CACHE_NAME = 'ai-team-shell-v1';

const OFFLINE_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>AI 小队 · 网络已断开</title>
<style>
  body{font-family:system-ui,-apple-system,sans-serif;background:#f4f6f5;color:#1d2420;margin:0;padding:24px;display:grid;place-items:center;min-height:100dvh}
  .card{background:#fff;border:1px solid #d9e2dc;border-radius:16px;max-width:400px;width:100%;padding:24px;box-shadow:0 10px 30px rgba(0,0,0,.06)}
  h1{font-size:20px;margin:0 0 10px}
  p{font-size:14px;line-height:1.65;color:#4f5d55;margin:0 0 16px}
  button{width:100%;padding:11px;border:0;border-radius:10px;background:#17a74e;color:#fff;font-size:15px;font-weight:600;cursor:pointer}
</style></head><body><main class="card">
<h1>暂时无法连接到 AI 小队</h1>
<p>当前网络不可用，或电脑端 AI 小队尚未启动。请检查网络连接和电脑端状态后重试。</p>
<button type="button" onclick="location.reload()">重新连接</button>
</main></body></html>`;

self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.includes('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(() => new Response(OFFLINE_HTML, {
        status: 503,
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
      }))
    );
    return;
  }

  if (/\.(?:js|css|svg|png|jpg|jpeg|webp|woff2|webmanifest)$/i.test(url.pathname)) {
    event.respondWith(
      fetch(request)
        .then(res => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then(cache => cache.put(request, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(request))
    );
  }
});
