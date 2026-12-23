// Service worker de la télécommande : garde la page et les assets déjà vus en
// cache pour que le scan du QR ouvre l'écran même si le Wi-Fi de la salle rame.
// Les réponses d'API ne passent jamais par le cache.
const CACHE = "night-light-remote-v2";
const PRECACHE = [
  "./remote",
  "./manifest.webmanifest",
  "./icon.svg",
  "./icon-180.png",
  "./icon-192.png",
  "./icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) =>
        Promise.allSettled(PRECACHE.map((url) => cache.add(url))),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.includes("/api/")) {
    // Les réponses d'API sont dynamiques et déjà en no-store côté serveur :
    // jamais dans le cache, sinon hors ligne on rejoue une file périmée.
    return;
  }
  if (url.pathname.endsWith("/sw.js")) return;
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok && response.type === "basic" && response.status === 200) {
          const copy = response.clone();
          void caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() =>
        caches.match(request).then((hit) => {
          if (hit !== undefined) return hit;
          if (request.mode === "navigate") {
            return caches.match("./remote").then((page) => page ?? Response.error());
          }
          return Response.error();
        }),
      ),
  );
});
