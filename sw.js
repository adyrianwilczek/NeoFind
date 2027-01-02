const CACHE = "neofind-v24";
const NETWORK_TIMEOUT_MS = 8000;
const SCOPE = self.registration.scope.endsWith("/")
  ? self.registration.scope
  : self.registration.scope + "/";
const SCOPE_URL = new URL(SCOPE);
const INDEX_URL = new URL("index.html", SCOPE).href;
const ASSETS = [
  "./",
  "index.html",
  "manifest.json",
  "opensearch.xml",
  "icon-192.png",
  "icon-512.png",
  "icon.png",
  "icon_round.png",
  "icon_nobg.png",
  "logo.png",
  "database.js",
  "neo-social.js",
  "holiday.js",
  "app/index.html",
  "vendor/firebase/firebase-app-compat.js",
  "vendor/firebase/firebase-auth-compat.js",
  "vendor/firebase/firebase-firestore-compat.js",
  "vendor/firebase/firebase-storage-compat.js",
  "credits.html",
  "awards.html",
  "assets/neofind-emojis/check.svg",
  "assets/neofind-emojis/code.svg",
  "assets/neofind-emojis/crown.svg",
  "assets/neofind-emojis/dev.svg",
  "assets/neofind-emojis/download.svg",
  "assets/neofind-emojis/file.svg",
  "assets/neofind-emojis/firework.svg",
  "assets/neofind-emojis/hello.svg",
  "assets/neofind-emojis/more.svg",
  "assets/neofind-emojis/no.svg",
  "assets/neofind-emojis/orb.svg",
  "assets/neofind-emojis/reset.svg",
  "assets/neofind-emojis/web.svg",
  "assets/neofind-emojis/yes.svg"
];

const assetUrl = path => new URL(path, SCOPE).href;

async function fetchWithTimeout(request) {
  const controller = new AbortController();
  let timeoutId;
  const timeout = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      controller.abort();
      reject(new Error("Network request timed out"));
    }, NETWORK_TIMEOUT_MS);
  });

  try {
    return await Promise.race([
      fetch(request, { signal: controller.signal }),
      timeout
    ]);
  } finally {
    clearTimeout(timeoutId);
  }
}

async function networkFirst(request, fallbackUrl = "") {
  try {
    const response = await fetchWithTimeout(request);
    if (response && response.ok) {
      const cache = await caches.open(CACHE);
      await cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  } catch (error) {
    // ignoreSearch pozwala offline obsłużyć np. neo-social.js?v=... .
    const cached = await caches.match(request, { ignoreSearch: true });
    if (cached) return cached;
    if (fallbackUrl) {
      const fallback = await caches.match(fallbackUrl);
      if (fallback) return fallback;
    }
    throw error;
  }
}

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(ASSETS.map(assetUrl)))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys
        .filter(key => key.startsWith("neofind-") && key !== CACHE)
        .map(key => caches.delete(key)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith(SCOPE_URL.pathname)) return;

  const isDocument = request.mode === "navigate" ||
    url.pathname === SCOPE_URL.pathname ||
    url.pathname === new URL(INDEX_URL).pathname;
  event.respondWith(networkFirst(request, isDocument ? INDEX_URL : ""));
});
