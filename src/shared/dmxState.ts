/**
 * Synchronisation du setup DMX avec le serveur.
 *
 * Le patch et les presets restent dans `localStorage` pour que les pages se
 * répondent sans latence, mais le serveur en garde une copie durable : le
 * lanceur ouvre un profil navigateur temporaire sur un port aléatoire, donc le
 * stockage local est vide à chaque lancement. Au démarrage, les valeurs du
 * serveur sont réécrites dans `localStorage` avant que les modules ne les
 * lisent ; chaque écriture locale est renvoyée au serveur, regroupée pour ne pas
 * marteler l'API pendant un glissement de curseur.
 */

import { PATCH_STORAGE_KEY } from "../core/dmx/patch";
import { setDmxPersistSink, type DmxPart } from "../core/dmx/persist";
import { ACTIVE_PRESET_STORAGE_KEY, PRESETS_STORAGE_KEY } from "../core/dmx/presets";

/** Au-delà, le show démarre sans attendre : le setup arrivera à la prochaine visite. */
const HYDRATE_TIMEOUT_MS = 1500;
/** Regroupement des écritures : une salve de curseur ne fait qu'un envoi. */
const FLUSH_DELAY_MS = 250;

interface DmxStatePayload {
  patch?: unknown;
  presets?: unknown;
  active?: unknown;
}

const pending = new Map<DmxPart, unknown>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** Réécrit dans `localStorage` ce que le serveur a conservé. */
export function applyDmxState(state: DmxStatePayload): void {
  const store = storage();
  if (store === null || typeof state !== "object" || state === null) return;
  try {
    if ("patch" in state && state.patch !== null && state.patch !== undefined) {
      store.setItem(PATCH_STORAGE_KEY, JSON.stringify(state.patch));
    }
    if ("presets" in state && Array.isArray(state.presets)) {
      store.setItem(PRESETS_STORAGE_KEY, JSON.stringify(state.presets));
    }
    if ("active" in state) {
      if (state.active === null) store.removeItem(ACTIVE_PRESET_STORAGE_KEY);
      else store.setItem(ACTIVE_PRESET_STORAGE_KEY, JSON.stringify(state.active));
    }
  } catch {
    // Stockage indisponible : le serveur reste la source, la page s'en passera.
  }
}

/** Lit le setup côté serveur et l'installe avant le démarrage des pages. */
export async function hydrateDmxState(): Promise<void> {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), HYDRATE_TIMEOUT_MS);
  try {
    const response = await fetch("/api/dmx", {
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) return;
    const payload = (await response.json()) as DmxStatePayload;
    applyDmxState(payload);
  } catch {
    // Serveur absent ou lent : le stockage local, s'il existe, fait foi.
  } finally {
    globalThis.clearTimeout(timer);
  }
}

async function flush(): Promise<void> {
  flushTimer = null;
  if (pending.size === 0) return;
  const body: Record<string, unknown> = {};
  for (const [part, value] of pending) body[part] = value;
  pending.clear();
  try {
    await fetch("/api/dmx", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    // Hors ligne : `localStorage` garde la valeur pour cette session.
  }
}

function schedule(part: DmxPart, value: unknown): void {
  pending.set(part, value);
  if (flushTimer !== null) return;
  flushTimer = globalThis.setTimeout(() => void flush(), FLUSH_DELAY_MS);
}

/**
 * Branche l'envoi des écritures DMX vers le serveur.
 *
 * À appeler au démarrage des pages, avant la première lecture du patch, puis
 * `hydrateDmxState()` pour récupérer le setup durable.
 */
export function installDmxPersistence(): void {
  setDmxPersistSink((part, value) => schedule(part, value));
}

/** Renvoie immédiatement les écritures en attente (tests, fin de session). */
export async function flushDmxPersistence(): Promise<void> {
  if (flushTimer !== null) {
    globalThis.clearTimeout(flushTimer);
    flushTimer = null;
  }
  await flush();
}

/** Exposé pour les tests : vide le tampon sans toucher au réseau. */
export function resetDmxPersistenceForTests(): void {
  pending.clear();
  if (flushTimer !== null) {
    globalThis.clearTimeout(flushTimer);
    flushTimer = null;
  }
  setDmxPersistSink(null);
}
