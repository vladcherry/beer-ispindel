// Service worker: приложение открывается без сети и показывает последние полученные данные.
//   Оболочка (HTML, config, иконки) — сначала сеть, без сети — из кэша.
//   Шрифты Google — из кэша, раз скачав (без них страница работает на системных).
//   GET /api/* воркера — сначала сеть, без сети — последний ответ с заголовком X-From-Cache.
// При изменении файлов оболочки подними VERSION, чтобы старый кэш удалился.

const VERSION = "v2";
const SHELL = `shell-${VERSION}`;
const STATIC = `static-${VERSION}`;
const DATA = "data-v3";
// Адрес воркера для кнопок в уведомлениях: его сообщает страница (в service worker нет localStorage).
const META = "meta-v1";

const SHELL_FILES = [
  "./",
  "./index.html",
  "./config.js",
  "./i18n.js",
  "./analysis.js",
  "./styles.js",
  "./recipe.js",
  "./recipes/index.json",
  "./recipes/hefeweizen-classic.json",
  "./recipes/witbier-classic.json",
  "./recipes/american-pale-ale-classic.json",
  "./recipes/irish-stout-classic.json",
  "./recipes/german-pils-classic.json",
  "./recipes/saison-classic.json",
  "./vendor/chart-4.4.1.umd.min.js",
  "./manifest.webmanifest",
  "./icons/icon.svg",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/apple-touch-icon.png",
  "./icons/badge-96.png",
];
const STATIC_HOSTS = ["fonts.googleapis.com", "fonts.gstatic.com"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL).then((c) => c.addAll(SHELL_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  const keep = [SHELL, STATIC, DATA, META];
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => !keep.includes(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  if (url.origin === self.location.origin) {
    event.respondWith(shell(req));
  } else if (STATIC_HOSTS.includes(url.hostname)) {
    event.respondWith(cacheFirst(req));
  } else if (url.pathname.startsWith("/api/") && !["/api/health", "/api/members", "/api/alerts", "/api/push/key", "/api/ai"].includes(url.pathname)
             && !url.searchParams.has("after")) {
    // Догрузка новых строк (?after=), журнал уведомлений и список участников идут мимо кэша:
    // иначе офлайн-копия затрётся неполными данными.
    event.respondWith(data(req, url));
  }
});

async function shell(req) {
  const cache = await caches.open(SHELL);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(req, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(req, { ignoreSearch: true })
      ?? (req.mode === "navigate" ? await cache.match("./index.html") : null);
    if (hit) return hit;
    throw err;
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(STATIC);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok || res.type === "opaque") cache.put(req, res.clone());
  return res;
}

// from/to в запросе меняются каждый раз, поэтому ключ кэша — путь, устройство и токен
// (хешем ключа доступа: у каждого стика свои данные, сам ключ в кэш не пишем).
async function dataKey(req, url) {
  const key = new URL(url.origin + url.pathname);
  const device = url.searchParams.get("device");
  if (device) key.searchParams.set("device", device);
  const token = req.headers.get("X-Access");
  if (token) {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
    key.searchParams.set("t", [...new Uint8Array(buf)].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join(""));
  }
  return key.toString();
}

async function data(req, url) {
  const cache = await caches.open(DATA);
  const key = await dataKey(req, url);
  try {
    const res = await fetch(req);
    if (res.ok) {
      const headers = new Headers(res.headers);
      headers.set("X-Cached-At", String(Date.now()));
      cache.put(key, new Response(await res.clone().blob(), { status: res.status, headers }));
    }
    return res;
  } catch (err) {
    const hit = await cache.match(key);
    if (!hit) throw err;
    const headers = new Headers(hit.headers);
    headers.set("X-From-Cache", hit.headers.get("X-Cached-At") || "1");
    // Ответ кросс-доменный: без этого страница не увидит наш заголовок.
    headers.set("Access-Control-Expose-Headers", "X-From-Cache");
    return new Response(await hit.blob(), { status: hit.status, headers });
  }
}

// Push: сервер присылает {title, body, tag, url}. Нажатие открывает приложение на нужном стике.
// icon — иконка приложения рядом с текстом; badge — одноцветный значок в строке состояния Android
// (без него там значок браузера).
self.addEventListener("push", (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = { body: event.data && event.data.text() }; }
  // Напоминание по рецепту — с кнопками «Сделано» и «Напомнить через 2 ч» (где браузер их показывает).
  event.waitUntil(self.registration.showNotification(d.title || "iSpindel", {
    body: d.body || "", tag: d.tag, renotify: !!d.tag, icon: "./icons/icon-192.png", badge: "./icons/badge-96.png",
    actions: Array.isArray(d.actions) ? d.actions.slice(0, 2) : undefined, data: { url: d.url || "./", ack: d.ack || null },
  }));
});

self.addEventListener("message", (event) => {
  const m = event.data || {};
  if (m.type === "api" && typeof m.base === "string") event.waitUntil(caches.open(META).then((c) => c.put("./api-base", new Response(m.base))));
});

// Кнопка в уведомлении: отметить на сервере по подписи из уведомления. Не вышло (нет адреса, нет сети) —
// открываем приложение, оно отметит само.
async function ack(data, op) {
  try {
    const hit = await (await caches.open(META)).match("./api-base");
    const base = hit && (await hit.text());
    if (!base) return false;
    const res = await fetch(base.replace(/\/+$/, "") + "/api/actions/ack", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...data.ack, op }),
    });
    return res.ok;
  } catch { return false; }
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const op = event.action === "done" || event.action === "snooze" ? event.action : null;
  let url = new URL(data.url || "./", self.registration.scope).href;
  event.waitUntil((async () => {
    if (op && data.ack) {
      if (await ack(data, op)) return;
      url += (url.includes("?") ? "&" : "?") + "op=" + op;
    }
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const win = wins.find((w) => w.url.startsWith(self.registration.scope));
    if (win) { await win.focus(); return win.navigate(url).catch(() => {}); }
    return self.clients.openWindow(url);
  })());
});
