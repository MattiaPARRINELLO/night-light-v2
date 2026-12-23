/**
 * Empêche la mise en veille de l'écran pendant une soirée.
 *
 * Le verrou est redemandé au retour de visibilité et après la première
 * interaction, seuls moments où le navigateur l'accorde.
 */
let sentinel: WakeLockSentinel | null = null;
let installed = false;

async function acquire(): Promise<void> {
  try {
    if (sentinel !== null || !("wakeLock" in navigator) || document.visibilityState !== "visible") {
      return;
    }
    sentinel = await navigator.wakeLock.request("screen");
    sentinel.addEventListener("release", () => {
      sentinel = null;
    });
  } catch {
    sentinel = null;
  }
}

export function installWakeLock(): void {
  if (installed || typeof navigator === "undefined") return;
  installed = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void acquire();
  });
  const kick = (): void => {
    void acquire();
  };
  window.addEventListener("pointerdown", kick, { once: true, capture: true });
  window.addEventListener("keydown", kick, { once: true, capture: true });
  void acquire();
}

export function releaseWakeLock(): void {
  if (sentinel === null) return;
  void sentinel.release().catch(() => undefined);
  sentinel = null;
}
