/**
 * Empêche la mise en veille de l'écran pendant une soirée.
 *
 * Le verrou est redemandé au retour de visibilité, quand le système le libère
 * (release) et périodiquement tant que la page reste visible : certains
 * navigateurs relâchent le verrou lors d'un changement d'onglet ou de système.
 */
let sentinel: WakeLockSentinel | null = null;
let installed = false;
let enabled = false;
let pending = false;
let retryTimer: number | null = null;
let checkTimer: number | null = null;

function clearTimers(): void {
  if (retryTimer !== null) {
    window.clearTimeout(retryTimer);
    retryTimer = null;
  }
  if (checkTimer !== null) {
    window.clearInterval(checkTimer);
    checkTimer = null;
  }
}

function scheduleRetry(): void {
  if (!enabled || retryTimer !== null) return;
  retryTimer = window.setTimeout(() => {
    retryTimer = null;
    void acquire();
  }, 1000);
}

async function acquire(): Promise<void> {
  try {
    if (
      !enabled ||
      pending ||
      sentinel !== null ||
      !("wakeLock" in navigator) ||
      document.visibilityState !== "visible"
    ) {
      return;
    }
    pending = true;
    const next = await navigator.wakeLock.request("screen");
    pending = false;
    if (!enabled) {
      void next.release().catch(() => undefined);
      return;
    }
    sentinel = next;
    next.addEventListener("release", () => {
      if (sentinel === next) sentinel = null;
      if (enabled && document.visibilityState === "visible") scheduleRetry();
    });
  } catch {
    pending = false;
    sentinel = null;
    if (enabled && document.visibilityState === "visible") scheduleRetry();
  }
}

export function installWakeLock(): void {
  if (installed || typeof navigator === "undefined") return;
  installed = true;
  enabled = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void acquire();
  });
  const kick = (): void => {
    void acquire();
  };
  window.addEventListener("pointerdown", kick, { once: true, capture: true });
  window.addEventListener("keydown", kick, { once: true, capture: true });
  checkTimer = window.setInterval(() => {
    if (document.visibilityState === "visible") void acquire();
  }, 15_000);
  void acquire();
}

export function releaseWakeLock(): void {
  enabled = false;
  pending = false;
  clearTimers();
  if (sentinel === null) return;
  const current = sentinel;
  sentinel = null;
  void current.release().catch(() => undefined);
}
