/**
 * Base d'URL quand l'application est servie derrière le tunnel public.
 *
 * En local, les pages vivent à la racine (`/remote`, `/api/...`). Derrière
 * Caddy, tout est monté sous `/nightlight/` : les appels REST, les WebSockets
 * et les pochettes doivent porter ce préfixe, que `location.pathname` révèle.
 */
export function apiBase(): string {
  const configured = import.meta.env.VITE_API_BASE as string | undefined;
  if (typeof configured === "string" && configured.trim() !== "") {
    return configured.trim().replace(/\/+$/, "");
  }
  const match = /^\/nightlight(?=\/|$)/.exec(location.pathname);
  return match === null ? "" : match[0];
}

/** Ajoute le préfixe public aux chemins d'API, sans toucher aux URL externes. */
export function apiUrl(path: string): string {
  if (!path.startsWith("/api")) return path;
  const base = apiBase();
  return base === "" ? path : `${base}${path}`;
}

/** Construit une URL WebSocket sur le même hôte, préfixe public compris. */
export function socketUrl(path: string): string {
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${location.host}${apiUrl(path)}`;
}
