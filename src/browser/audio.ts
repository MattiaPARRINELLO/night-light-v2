/**
 * Moteur de lecture : une seule source de vérité pour la position musicale.
 * C'est `audio.currentTime` qui pilote le spectacle, ce qui garantit une
 * synchronisation exacte après une pause, une reprise ou un retour en arrière.
 */
export class AudioEngine {
  readonly element: HTMLAudioElement;
  private endedHandlers: Array<() => void> = [];
  /**
   * Coupe définitive du son, pour une page intégrée dans une autre.
   *
   * Ce n'est pas un simple volume à zéro : les réglages de la page show
   * rappellent `setVolume` à chaque interaction, et remonteraient le son si le
   * mode intégré ne restait pas prioritaire.
   */
  private muted = false;
  private objectUrl: string | null = null;
  private readonly prepared = new Map<string, string>();

  constructor() {
    this.element = document.createElement("audio");
    this.element.preload = "auto";
    this.element.volume = 0.8;
    this.element.setAttribute("aria-hidden", "true");
    this.element.style.display = "none";
    document.body.append(this.element);
  }

  load(src: string): void {
    this.element.src = src;
    this.element.load();
  }

  /**
   * Charge le morceau en mémoire locale avant lecture.
   *
   * Un flux direct vers l'API coupe le son dès que le serveur redémarre. En
   * récupérant le blob d'abord, le morceau continue de jouer même si le
   * serveur disparaît pendant la soirée.
   */
  /** Précharge un morceau en blob local pour un changement de piste instantané. */
  async prepare(url: string): Promise<void> {
    if (this.prepared.has(url)) return;
    try {
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) return;
      const blob = await response.blob();
      if (this.prepared.size >= 3) {
        const oldest = this.prepared.keys().next().value;
        if (oldest !== undefined) {
          const oldUrl = this.prepared.get(oldest);
          this.prepared.delete(oldest);
          if (oldUrl !== undefined) URL.revokeObjectURL(oldUrl);
        }
      }
      this.prepared.set(url, URL.createObjectURL(blob));
    } catch {
      // Le préchargement est facultatif : loadResilient refera le travail.
    }
  }

  async loadResilient(url: string): Promise<void> {
    const ready = this.prepared.get(url);
    if (ready !== undefined) {
      this.prepared.delete(url);
      if (this.objectUrl !== null) URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = ready;
      this.load(ready);
      return;
    }
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const response = await fetch(url, { cache: "no-store" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const blob = await response.blob();
        if (this.objectUrl !== null) URL.revokeObjectURL(this.objectUrl);
        this.objectUrl = URL.createObjectURL(blob);
        this.load(this.objectUrl);
        return;
      } catch (error) {
        lastError = error;
        await new Promise((resolve) => window.setTimeout(resolve, 250 * (attempt + 1)));
      }
    }
    void lastError;
    // Dernier recours : flux direct si le téléchargement échoue.
    this.load(url);
  }

  async play(): Promise<void> {
    try {
      await this.element.play();
    } catch (error) {
      const name = (error as Error).name;
      if (name === "AbortError") return;
      throw error;
    }
  }

  pause(): void {
    this.element.pause();
  }

  seek(time: number): void {
    if (Number.isFinite(time)) this.element.currentTime = Math.max(0, time);
  }

  setVolume(volume: number): void {
    if (this.muted) {
      this.element.volume = 0;
      return;
    }
    this.element.volume = Math.min(1, Math.max(0, volume));
  }

  /** Coupe le son pour de bon, même si l'interface rappelle `setVolume`. */
  mute(): void {
    this.muted = true;
    this.element.volume = 0;
  }

  get currentTime(): number {
    return this.element.currentTime;
  }

  get duration(): number {
    const value = this.element.duration;
    return Number.isFinite(value) ? value : 0;
  }

  get paused(): boolean {
    return this.element.paused;
  }

  onEnded(handler: () => void): void {
    this.endedHandlers.push(handler);
    this.element.addEventListener("ended", handler);
  }

  on(
    event: "play" | "pause" | "timeupdate" | "loadedmetadata" | "error" | "durationchange",
    handler: () => void,
  ): void {
    this.element.addEventListener(event, handler);
  }

  dispose(): void {
    for (const handler of this.endedHandlers) this.element.removeEventListener("ended", handler);
    this.endedHandlers = [];
    this.element.pause();
    this.element.removeAttribute("src");
    this.element.load();
    if (this.objectUrl !== null) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }
  }
}
