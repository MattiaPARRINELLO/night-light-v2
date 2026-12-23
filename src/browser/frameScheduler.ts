/**
 * Planificateur d'images qui continue de tourner quand l'onglet passe en
 * arrière-plan.
 *
 * `requestAnimationFrame` est suspendu dans un onglet caché, ce qui figeait le
 * rendu et donc le directeur DMX alors que la musique continuait. Un Web Worker
 * n'est pas bridé comme les minuteurs de la page : il envoie un tick à ~30 Hz
 * et les boucles en attente reçoivent leur prochaine image même cachées.
 */

type FrameCallback = (timestamp: number) => void;

interface PendingFrame {
  callback: FrameCallback;
  raf: number;
  fired: boolean;
  /** Instant de planification, pour détecter un rAF suspendu par le navigateur. */
  createdAt: number;
}

const pending = new Map<number, PendingFrame>();
let nextId = 1;
let worker: Worker | null = null;
let workerStarted = false;

export function tickStageFrames(timestamp = performance.now()): void {
  // Copie d'abord : le callback de boucle planifie l'image suivante, et une
  // Map parcourue pendant son ajout rejouerait cette image en boucle.
  const due = Array.from(pending.entries());
  for (const [id, entry] of due) {
    if (entry.fired || pending.get(id) !== entry) continue;
    // Onglet caché, fenêtre sans focus ou bureau virtuel changé : rAF est
    // suspendu ou fortement ralenti par le navigateur sans forcément passer
    // document.hidden à true. On prend alors le relais dès qu'une image attend
    // depuis trop longtemps.
    const stale = timestamp - entry.createdAt >= 45;
    if (!document.hidden && document.hasFocus() && !stale) continue;
    entry.fired = true;
    cancelAnimationFrame(entry.raf);
    pending.delete(id);
    entry.callback(timestamp);
  }
}

function ensureWorker(): void {
  if (workerStarted || typeof document === "undefined") return;
  workerStarted = true;
  if (typeof Worker !== "undefined") {
    try {
      const source =
        "let id=setInterval(()=>postMessage(0),33);onmessage=(e)=>{if(e.data==='stop'){clearInterval(id);id=null}else if(e.data==='start'&&id===null){id=setInterval(()=>postMessage(0),33)}}";
      const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
      worker = new Worker(url);
      worker.onmessage = () => tickStageFrames();
      return;
    } catch {
      worker = null;
    }
  }
  // Repli sans Worker : utile seulement pour les navigateurs très anciens.
  window.setInterval(() => tickStageFrames(), 33);
}

/** Demande une image, par rAF si visible ou par le ticker ouvrier si caché. */
export function requestStageFrame(callback: FrameCallback): number {
  ensureWorker();
  const id = nextId;
  nextId += 1;
  const entry: PendingFrame = {
    callback,
    raf: 0,
    fired: false,
    createdAt: performance.now(),
  };
  pending.set(id, entry);
  entry.raf = requestAnimationFrame((timestamp) => {
    if (entry.fired) return;
    entry.fired = true;
    pending.delete(id);
    callback(timestamp);
  });
  return id;
}

export function cancelStageFrame(id: number): void {
  const entry = pending.get(id);
  if (entry === undefined) return;
  entry.fired = true;
  cancelAnimationFrame(entry.raf);
  pending.delete(id);
}

export function hasPendingStageFrame(id: number): boolean {
  return pending.has(id);
}
