const CACHE_NAME = "ssw-tracker-v1";
const STATIC_ASSETS = [
  "./data/baseline.json",
  "./vendor/plotly-basic.min.js",
  "./icons/icon-192-v2.png",
  "./icons/icon-512-v2.png",
  "./manifest.json"
];
const APP_SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll([...STATIC_ASSETS, ...APP_SHELL]))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  const isStaticAsset =
    url.pathname.endsWith("baseline.json") ||
    url.pathname.endsWith("plotly-basic.min.js") ||
    url.pathname.includes("/icons/");

  if (isStaticAsset) {
    // Cache-first for heavy/immutable assets
    event.respondWith(
      caches.match(event.request).then((cached) => {
        if (cached) return cached;
        return fetch(event.request).then((resp) => {
          if (resp.ok) {
            const copy = resp.clone();
            caches.open(CACHE_NAME).then((c) => c.put(event.request, copy));
          }
          return resp;
        });
      })
    );
    return;
  }

  // Network-first for HTML, CSS, JS, and live_data.json (prevents stale builds/data)
  event.respondWith(
    fetch(event.request)
      .then((resp) => {
        if (resp.ok && !url.searchParams.has("t")) {
          const copy = resp.clone();
          caches.open(CACHE_NAME).then((c) => c.put(event.request, copy));
        }
        return resp;
      })
      .catch(() => caches.match(event.request, { ignoreSearch: true }))
  );
});
