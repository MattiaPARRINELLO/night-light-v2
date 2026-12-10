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
 *
 * Les envois sont sérialisés et conservés jusqu'à un refus définitif : une
 * coupure réseau ne doit pas perdre un patch déjà modifié à l'écran.
 */

import { PATCH_STORAGE_KEY } from "../core/dmx/patch";
import { setDmxPersistSink, type DmxPart } from "../core/dmx/persist";
import { ACTIVE_PRESET_STORAGE_KEY, PRESETS_STORAGE_KEY } from "../core/dmx/presets";

/** Au-delà, le show démarre sans attendre : le setup arrivera à la prochaine visite. */
const HYDRATE_TIMEOUT_MS = 1500;
/** Regroupement des écritures : une salve de curseur ne fait qu'un envoi. */
const FLUSH_DELAY_MS = 250;
/** Nouvelle tentative après un échec réseau, sans marteler le serveur. */
const FLUSH_RETRY_MS = 1500;
/** Marque du dernier état serveur appliqué ou écrit, pour refuser un état périmé. */
const UPDATED_AT_KEY = "night-light-dmx-updated-at";
/**
 * Horodatage de la dernière écriture locale, partagé par toutes les pages de
 * l'origine. Une hydratation partie avant cette écriture ne doit pas l'écraser,
 * même si l'écriture vient d'une autre fenêtre.
 */
const LOCAL_WRITE_KEY = "night-light-dmx-local-write-at";
/**
 * Écriture locale pas encore acquittée par le serveur. Tant qu'elle existe,
 * un GET peut renvoyer l'état d'avant : l'appliquer ferait reculer le setup.
 */
const PENDING_KEY = "night-light-dmx-write-pending";
/** Au-delà, l'écriture vient d'une page morte : on ne bloque plus l'hydratation. */
const PENDING_STALE_MS = 10_000;
/** Au-delà, un preset actif vient d'un lancement précédent, pas d'une autre page. */
const ACTIVE_PRESET_MAX_AGE_MS = 30_000;

interface DmxStatePayload {
  patch?: unknown;
  presets?: unknown;
  /** Horodatage serveur, en millisecondes. */
  updatedAt?: unknown;
}

const pending = new Map<DmxPart, unknown>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushPromise: Promise<void> | null = null;
let exitWatched = false;
/** Horodatage de la dernière écriture programmée par cette page. */
let lastScheduledAt = 0;

const STORAGE_KEYS: Record<DmxPart, string> = {
  patch: PATCH_STORAGE_KEY,
  presets: PRESETS_STORAGE_KEY,
};

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function numberAtLeastZero(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

/** Copie figée d'une valeur au moment de sa programmation. */
function snapshot(value: unknown): unknown {
  try {
    return structuredClone(value);
  } catch {
    try {
      return JSON.parse(JSON.stringify(value));
    } catch {
      return value;
    }
  }
}

/** Réécrit dans `localStorage` ce que le serveur a conservé. */
export function applyDmxState(
  state: DmxStatePayload,
  options: { backfill?: boolean } = {},
): void {
  const store = storage();
  if (store === null || typeof state !== "object" || state === null) return;
  const serverAt = numberAtLeastZero(state.updatedAt);
  let localAt = 0;
  try {
    localAt = numberAtLeastZero(Number(store.getItem(UPDATED_AT_KEY)));
  } catch {
    localAt = 0;
  }
  // Un état local plus récent vient d'un autre onglet ou d'une écriture en
  // cours : un GET parti avant ne doit pas l'écraser.
  if (serverAt > 0 && localAt > serverAt) return;

  try {
    if ("patch" in state && state.patch !== null && state.patch !== undefined) {
      store.setItem(PATCH_STORAGE_KEY, JSON.stringify(state.patch));
    }
    if ("presets" in state && Array.isArray(state.presets)) {
      store.setItem(PRESETS_STORAGE_KEY, JSON.stringify(state.presets));
    }
    if (serverAt > 0) store.setItem(UPDATED_AT_KEY, String(serverAt));
  } catch {
    // Stockage indisponible : le serveur reste la source, la page s'en passera.
  }

  if (options.backfill === true) backfillFromLocal(state, store);
}

/** Pousse vers le serveur ce qu'il ne connaît pas encore mais qui existe en local. */
function backfillFromLocal(state: DmxStatePayload, store: Storage): void {
  for (const part of ["patch", "presets"] as const) {
    if (part in state) continue;
    let raw: string | null;
    try {
      raw = store.getItem(STORAGE_KEYS[part]);
    } catch {
      return;
    }
    if (raw === null) continue;
    try {
      schedule(part, JSON.parse(raw));
    } catch {
      // Valeur locale illisible : le serveur n'a rien de mieux à garder.
    }
  }
}

/** Lit le setup côté serveur et l'installe avant le démarrage des pages. */
export async function hydrateDmxState(): Promise<void> {
  // Une écriture locale pendant la requête rend le GET caduc : l'appliquer
  // écraserait un réglage plus récent (cas d'un iframe show et du parent).
  const requestStartedAt = Date.now();
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), HYDRATE_TIMEOUT_MS);
  try {
    const response = await fetch("/api/dmx", {
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) return;
    const payload = (await response.json()) as DmxStatePayload;
    // La lecture du corps est elle aussi une attente : une autre fenêtre peut
    // avoir écrit pendant ce temps. On contrôle donc après, juste avant
    // d'appliquer.
    let writtenAt = 0;
    try {
      writtenAt = numberAtLeastZero(Number(storage()?.getItem(LOCAL_WRITE_KEY) ?? 0));
    } catch {
      writtenAt = 0;
    }
    if (writtenAt >= requestStartedAt) return;
    // Une écriture encore dans la file (venue de cette page ou d'une autre)
    // rend le GET caduc : le serveur peut n'avoir pas encore reçu le PUT.
    if (hasUnacknowledgedWrite()) return;
    applyDmxState(payload, { backfill: true });
  } catch {
    // Serveur absent ou lent : le stockage local, s'il existe, fait foi.
  } finally {
    globalThis.clearTimeout(timer);
  }
}

function pendingWrittenAt(): number {
  try {
    return numberAtLeastZero(Number(storage()?.getItem(PENDING_KEY) ?? 0));
  } catch {
    return 0;
  }
}

/** Une écriture part vers le serveur mais n'est pas encore acquittée. */
function hasUnacknowledgedWrite(): boolean {
  const at = pendingWrittenAt();
  return at > 0 && Date.now() - at <= PENDING_STALE_MS;
}

/** Efface la marque d'écriture en attente si c'est bien la nôtre qui est partie. */
function markAcknowledged(): void {
  if (pending.size > 0) return;
  const store = storage();
  if (store === null) return;
  try {
    if (store.getItem(PENDING_KEY) === String(lastScheduledAt)) store.removeItem(PENDING_KEY);
  } catch {
    // Stockage indisponible : la marque disparaîtra avec la session.
  }
}

function takePending(): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const [part, value] of pending) body[part] = value;
  pending.clear();
  return body;
}

function requeue(body: Record<string, unknown>): void {
  for (const [part, value] of Object.entries(body)) {
    const key = part as DmxPart;
    // Une valeur plus récente déjà programmée gagne sur celle qui a échoué.
    if (!pending.has(key)) pending.set(key, value);
  }
}

async function send(body: Record<string, unknown>): Promise<boolean> {
  try {
    const response = await fetch("/api/dmx", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    // L'acquittement ne dit rien des champs non envoyés : c'est l'hydratation
    // seule qui marque ce qui a été synchronisé depuis le serveur.
    return response.ok;
  } catch {
    return false;
  }
}

function scheduleFlush(delay: number = FLUSH_DELAY_MS): void {
  if (flushTimer !== null) return;
  flushTimer = globalThis.setTimeout(() => {
    flushTimer = null;
    void flush();
  }, delay);
}

function drain(): Promise<void> {
  const run = async (): Promise<void> => {
    try {
      while (pending.size > 0) {
        const body = takePending();
        const accepted = await send(body);
        if (!accepted) {
          requeue(body);
          scheduleFlush(FLUSH_RETRY_MS);
          return;
        }
      }
      markAcknowledged();
    } finally {
      flushPromise = null;
    }
  };
  return run();
}

function flush(): Promise<void> {
  if (flushPromise !== null) return flushPromise;
  // Une file vide ne crée pas de promesse : `drain` la résoudrait avant
  // l'affectation, qui retiendrait ensuite une promesse déjà terminée et
  // empêcherait toutes les écritures suivantes de partir.
  if (pending.size === 0) return Promise.resolve();
  flushPromise = drain();
  return flushPromise;
}

function schedule(part: DmxPart, value: unknown): void {
  const now = Date.now();
  lastScheduledAt = now;
  try {
    storage()?.setItem(LOCAL_WRITE_KEY, String(now));
    storage()?.setItem(PENDING_KEY, String(now));
  } catch {
    // Stockage indisponible : seule cette fenêtre verra l'écriture.
  }
  pending.set(part, snapshot(value));
  scheduleFlush();
}

/** Renvoie les dernières écritures si la page se ferme avant le délai. */
function flushOnExit(): void {
  if (pending.size === 0) return;
  const body = takePending();
  try {
    void fetch("/api/dmx", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      keepalive: true,
    });
  } catch {
    // Dernier instant de vie de la page : rien d'autre à faire.
  }
}

function watchExit(): void {
  if (exitWatched || typeof window === "undefined") return;
  exitWatched = true;
  window.addEventListener("pagehide", flushOnExit);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushOnExit();
  });
}

/**
 * Branche l'envoi des écritures DMX vers le serveur.
 *
 * À appeler au démarrage des pages, avant la première lecture du patch, puis
 * `hydrateDmxState()` pour récupérer le setup durable.
 */
export function installDmxPersistence(): void {
  setDmxPersistSink((part, value) => schedule(part, value));
  watchExit();
}

/**
 * Oublie un preset actif qui date d'un lancement précédent.
 *
 * Un effet déclenché dans une autre page de la même session porte un `at`
 * récent : le garder permet au show et à `/dmx` de partager l'effet en cours.
 * Au-delà de quelques dizaines de secondes, il vient forcément d'avant la
 * fermeture, et le rejouer rallumerait la salle sans que personne l'ait demandé.
 */
export function discardStaleActivePreset(): void {
  const store = storage();
  if (store === null) return;
  let raw: string | null;
  try {
    raw = store.getItem(ACTIVE_PRESET_STORAGE_KEY);
  } catch {
    return;
  }
  if (raw === null) return;
  let at = 0;
  try {
    const parsed = JSON.parse(raw) as { at?: unknown };
    if (typeof parsed.at === "number" && Number.isFinite(parsed.at)) at = parsed.at;
  } catch {
    at = 0;
  }
  if (Date.now() - at <= ACTIVE_PRESET_MAX_AGE_MS) return;
  try {
    store.removeItem(ACTIVE_PRESET_STORAGE_KEY);
  } catch {
    // Stockage indisponible : rien à oublier.
  }
}

/** Renvoie immédiatement les écritures en attente (tests, fin de session). */
export async function flushDmxPersistence(): Promise<void> {
  if (flushTimer !== null) {
    globalThis.clearTimeout(flushTimer);
    flushTimer = null;
  }
  await flush();
}

/** Remet le module à zéro entre deux tests. */
export function resetDmxPersistenceForTests(): void {
  pending.clear();
  if (flushTimer !== null) {
    globalThis.clearTimeout(flushTimer);
    flushTimer = null;
  }
  flushPromise = null;
  setDmxPersistSink(null);
}
