/**
 * Télécommande de lecture : carte « En cours », file d'attente en temps réel,
 * recherche dans la bibliothèque et ajout Deezer.
 *
 * Le serveur est la source de vérité : cet écran affiche le `QueueState` reçu
 * par le WebSocket et n'écrit que par les appels REST du contrat partagé.
 */

import {
  QueueLink,
  addQueueEntry,
  clearQueue,
  fetchQueueState,
  moveQueueEntry,
  nextQueue,
  playQueueEntry,
  removeQueueEntry,
  setQueuePaused,
  type PreparationState,
  type QueueEntry,
  type QueueLinkStatus,
  type QueueState,
} from "../shared/queue";

interface PlayerOptions {
  token?: string;
  onStatus: (status: QueueLinkStatus) => void;
}

interface LibraryTrack {
  path: string;
  title: string;
  artist: string;
  album: string;
  durationSec: number;
}

interface LibraryPayload {
  items?: unknown;
}

const PREPARATION_LABELS: Record<PreparationState, string> = {
  ready: "Prêt",
  preparing: "Préparation",
  pending: "En attente",
  error: "Erreur",
};

const RESULT_LIMIT = 30;
const MSG_CLEAR_MS = 4000;

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (node === null) throw new Error(`Élément manquant dans la page : #${id}`);
  return node as T;
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const total = Math.floor(seconds);
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message !== "" ? error.message : "Action impossible.";
}

/** Affiche un message discret qui s'efface seul. */
function flashMessage(node: HTMLElement, text: string, timeout = MSG_CLEAR_MS): void {
  node.textContent = text;
  if (text === "") return;
  const shown = text;
  window.setTimeout(() => {
    if (node.textContent === shown) node.textContent = "";
  }, timeout);
}

function isLibraryTrack(raw: unknown): raw is LibraryTrack {
  if (typeof raw !== "object" || raw === null) return false;
  const item = raw as Record<string, unknown>;
  return (
    typeof item.path === "string" &&
    typeof item.title === "string" &&
    typeof item.artist === "string"
  );
}

function authHeaders(token: string | undefined): HeadersInit {
  return token === undefined || token === "" ? {} : { Authorization: `Bearer ${token}` };
}

export function initPlayer({ token, onStatus }: PlayerOptions): void {
  /* -------------------------------------------------------------- éléments */
  const nowTitle = el<HTMLElement>("rm-now-title");
  const nowArtist = el<HTMLElement>("rm-now-artist");
  const progress = el<HTMLElement>("rm-progress");
  const progressFill = el<HTMLElement>("rm-progress-fill");
  const positionLabel = el<HTMLElement>("rm-position");
  const durationLabel = el<HTMLElement>("rm-duration");
  const pauseButton = el<HTMLButtonElement>("rm-pause");
  const nextButton = el<HTMLButtonElement>("rm-next");
  const nowMessage = el<HTMLElement>("rm-now-msg");

  const queueCount = el<HTMLElement>("rm-queue-count");
  const queueList = el<HTMLUListElement>("rm-queue-list");
  const queueEmpty = el<HTMLElement>("rm-queue-empty");
  const queueMessage = el<HTMLElement>("rm-queue-msg");
  const clearButton = el<HTMLButtonElement>("rm-clear");

  const libraryForm = el<HTMLFormElement>("rm-lib-form");
  const libraryQuery = el<HTMLInputElement>("rm-lib-query");
  const libraryMessage = el<HTMLElement>("rm-lib-msg");
  const libraryResults = el<HTMLUListElement>("rm-lib-results");

  const deezerForm = el<HTMLFormElement>("rm-deezer-form");
  const deezerTitle = el<HTMLInputElement>("rm-deezer-title");
  const deezerArtist = el<HTMLInputElement>("rm-deezer-artist");
  const deezerMessage = el<HTMLElement>("rm-deezer-msg");

  let state: QueueState | null = null;

  /* ----------------------------------------------------------------- onglets */
  const tabs: Array<{ tab: HTMLButtonElement; panel: HTMLElement }> = [
    { tab: el<HTMLButtonElement>("rm-tab-light"), panel: el<HTMLElement>("rm-panel-light") },
    { tab: el<HTMLButtonElement>("rm-tab-queue"), panel: el<HTMLElement>("rm-panel-queue") },
    { tab: el<HTMLButtonElement>("rm-tab-add"), panel: el<HTMLElement>("rm-panel-add") },
  ];

  function activateTab(target: HTMLButtonElement): void {
    for (const { tab, panel } of tabs) {
      const active = tab === target;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
      panel.hidden = !active;
    }
  }

  tabs.forEach(({ tab }, index) => {
    tab.addEventListener("click", () => activateTab(tab));
    tab.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
      event.preventDefault();
      const step = event.key === "ArrowRight" ? 1 : -1;
      const next = tabs[(index + step + tabs.length) % tabs.length];
      if (next === undefined) return;
      activateTab(next.tab);
      next.tab.focus();
    });
  });

  /* -------------------------------------------------------------- rendu now */
  function paintNow(current: QueueState): void {
    const entry = current.current;
    if (entry === null) {
      nowTitle.textContent = "Rien en cours";
      nowArtist.textContent = "Aucun morceau dans le lecteur.";
      progressFill.style.width = "0%";
      progress.setAttribute("aria-valuenow", "0");
      positionLabel.textContent = "0:00";
      durationLabel.textContent = "0:00";
      pauseButton.textContent = "Pause";
      pauseButton.disabled = true;
      nextButton.disabled = true;
      return;
    }

    nowTitle.textContent = entry.title;
    nowArtist.textContent = entry.artist.trim() === "" ? "Artiste inconnu" : entry.artist;

    const duration = entry.durationSec > 0 ? entry.durationSec : 0;
    const position = Math.max(0, current.playback.positionSec);
    const percent = duration > 0 ? Math.max(0, Math.min(100, (position / duration) * 100)) : 0;
    progressFill.style.width = `${percent.toFixed(1)}%`;
    progress.setAttribute("aria-valuenow", String(Math.round(percent)));
    positionLabel.textContent = formatTime(position);
    durationLabel.textContent = duration > 0 ? formatTime(duration) : "0:00";

    pauseButton.textContent = current.playback.status === "paused" ? "Reprendre" : "Pause";
    pauseButton.disabled = false;
    nextButton.disabled = false;
  }

  /* ------------------------------------------------------------ rendu file */
  function queueActionButton(
    label: string,
    ariaLabel: string,
    disabled: boolean,
    handler: () => void,
  ): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "rm-icon-btn";
    button.textContent = label;
    button.setAttribute("aria-label", ariaLabel);
    button.disabled = disabled;
    button.addEventListener("click", handler);
    return button;
  }

  async function mutate(
    action: () => Promise<QueueState>,
    messageNode: HTMLElement,
  ): Promise<QueueState | null> {
    try {
      const next = await action();
      applyState(next);
      return next;
    } catch (error) {
      flashMessage(messageNode, errorMessage(error));
      return null;
    }
  }

  function paintQueue(current: QueueState): void {
    const entries = current.queue;
    queueCount.textContent =
      entries.length === 1 ? "1 morceau en attente" : `${entries.length} morceaux en attente`;
    clearButton.disabled = entries.length === 0;
    queueEmpty.hidden = entries.length > 0;
    queueList.replaceChildren();

    entries.forEach((entry: QueueEntry, index: number) => {
      const item = document.createElement("li");
      item.className = "rm-queue-item";

      const info = document.createElement("div");
      info.className = "rm-queue-info";

      const title = document.createElement("span");
      title.className = "rm-queue-title";
      title.textContent = entry.title;

      const artist = document.createElement("span");
      artist.className = "rm-queue-artist";
      artist.textContent = entry.artist.trim() === "" ? "Artiste inconnu" : entry.artist;

      info.append(title, artist);

      const heading = document.createElement("div");
      heading.className = "rm-queue-heading";

      const badge = document.createElement("span");
      badge.className = `rm-badge rm-badge-${entry.preparation}`;
      badge.textContent = PREPARATION_LABELS[entry.preparation];
      if (entry.preparation === "error" && entry.preparationError !== "") {
        badge.title = entry.preparationError;
      }
      heading.append(info, badge);

      const actions = document.createElement("div");
      actions.className = "rm-queue-actions";
      actions.append(
        queueActionButton("↑", `Monter ${entry.title}`, index === 0, () => {
          void mutate(() => moveQueueEntry(entry.id, index - 1, token), queueMessage);
        }),
        queueActionButton("↓", `Descendre ${entry.title}`, index === entries.length - 1, () => {
          void mutate(() => moveQueueEntry(entry.id, index + 1, token), queueMessage);
        }),
        queueActionButton("Lire", `Lire ${entry.title} maintenant`, false, () => {
          void mutate(() => playQueueEntry(entry.id, token), queueMessage);
        }),
        queueActionButton("×", `Retirer ${entry.title}`, false, () => {
          void mutate(() => removeQueueEntry(entry.id, token), queueMessage);
        }),
      );

      item.append(heading, actions);
      queueList.append(item);
    });
  }

  function applyState(next: QueueState): void {
    state = next;
    paintNow(next);
    paintQueue(next);
  }

  /* ---------------------------------------------------------- actions now */
  pauseButton.addEventListener("click", () => {
    if (state === null || state.current === null) return;
    const paused = state.playback.status !== "paused";
    void mutate(() => setQueuePaused(paused, token), nowMessage);
  });

  nextButton.addEventListener("click", () => {
    void mutate(() => nextQueue(token), nowMessage);
  });

  clearButton.addEventListener("click", () => {
    void mutate(() => clearQueue(token), queueMessage);
  });

  /* ----------------------------------------------------- recherche library */
  async function searchLibrary(rawQuery: string): Promise<LibraryTrack[]> {
    const params = new URLSearchParams();
    if (rawQuery !== "") params.set("q", rawQuery);
    const response = await fetch(`/api/library?${params.toString()}`, {
      cache: "no-store",
      headers: authHeaders(token),
    });
    if (!response.ok) {
      let detail = `Recherche impossible (${response.status}).`;
      try {
        const payload = (await response.json()) as { detail?: unknown };
        if (typeof payload.detail === "string" && payload.detail !== "") detail = payload.detail;
      } catch {
        // Corps illisible : on garde le message générique.
      }
      throw new Error(detail);
    }
    const payload = (await response.json()) as LibraryPayload;
    if (!Array.isArray(payload.items)) return [];
    return payload.items.filter(isLibraryTrack);
  }

  function libraryTrackFrom(raw: LibraryTrack): LibraryTrack {
    return {
      path: raw.path,
      title: raw.title,
      artist: raw.artist,
      album: typeof raw.album === "string" ? raw.album : "",
      durationSec: typeof raw.durationSec === "number" ? raw.durationSec : 0,
    };
  }

  async function addLibraryTrack(track: LibraryTrack): Promise<QueueState> {
    return addQueueEntry(
      {
        source: "library",
        path: track.path,
        title: track.title,
        artist: track.artist,
        album: track.album,
        durationSec: track.durationSec,
      },
      token,
    );
  }

  function clearLibrarySearch(): void {
    libraryQuery.value = "";
    libraryResults.replaceChildren();
  }

  function findLibraryEntry(current: QueueState, path: string): QueueEntry | undefined {
    const pending = current.queue.find((entry) => entry.source === "library" && entry.path === path);
    if (pending !== undefined) return pending;
    const active = current.current;
    if (active !== null && active.source === "library" && active.path === path) return active;
    return undefined;
  }

  function renderLibraryResults(rawItems: LibraryTrack[]): void {
    libraryResults.replaceChildren();
    const items = rawItems.slice(0, RESULT_LIMIT).map(libraryTrackFrom);
    for (const track of items) {
      const item = document.createElement("li");
      item.className = "rm-result";

      const info = document.createElement("div");
      info.className = "rm-queue-info";

      const title = document.createElement("span");
      title.className = "rm-queue-title";
      title.textContent = track.title;

      const artist = document.createElement("span");
      artist.className = "rm-queue-artist";
      const parts = [track.artist.trim() === "" ? "Artiste inconnu" : track.artist];
      if (track.album.trim() !== "") parts.push(track.album);
      if (track.durationSec > 0) parts.push(formatTime(track.durationSec));
      artist.textContent = parts.join(" · ");

      info.append(title, artist);

      const actions = document.createElement("div");
      actions.className = "rm-queue-actions";

      const addButton = document.createElement("button");
      addButton.type = "button";
      addButton.className = "rm-btn rm-btn-small";
      addButton.textContent = "Ajouter";
      addButton.addEventListener("click", () => {
        void (async () => {
          try {
            const next = await addLibraryTrack(track);
            applyState(next);
            clearLibrarySearch();
            flashMessage(libraryMessage, "Ajouté à la file.");
          } catch (error) {
            flashMessage(libraryMessage, errorMessage(error));
          }
        })();
      });

      const playButton = document.createElement("button");
      playButton.type = "button";
      playButton.className = "rm-btn rm-btn-small rm-btn-primary";
      playButton.textContent = "Lire maintenant";
      playButton.addEventListener("click", () => {
        void (async () => {
          try {
            const added = await addLibraryTrack(track);
            applyState(added);
            const entry = findLibraryEntry(added, track.path);
            if (entry === undefined) {
              flashMessage(libraryMessage, "Entrée introuvable dans la file.");
              return;
            }
            const played = await playQueueEntry(entry.id, token);
            applyState(played);
            clearLibrarySearch();
            flashMessage(libraryMessage, "Lecture lancée.");
          } catch (error) {
            flashMessage(libraryMessage, errorMessage(error));
          }
        })();
      });

      actions.append(addButton, playButton);
      item.append(info, actions);
      libraryResults.append(item);
    }
  }

  libraryForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const query = libraryQuery.value.trim();
    flashMessage(libraryMessage, "Recherche…", 1500);
    void (async () => {
      try {
        const items = await searchLibrary(query);
        renderLibraryResults(items);
        if (items.length === 0) {
          flashMessage(libraryMessage, "Aucun résultat.");
          return;
        }
        const shown = Math.min(items.length, RESULT_LIMIT);
        flashMessage(
          libraryMessage,
          shown === 1 ? "1 résultat." : `${shown} résultats.`,
          MSG_CLEAR_MS,
        );
      } catch (error) {
        libraryResults.replaceChildren();
        flashMessage(libraryMessage, errorMessage(error), 6000);
      }
    })();
  });

  /* ------------------------------------------------------------- ajout Deezer */
  deezerForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const title = deezerTitle.value.trim();
    const artist = deezerArtist.value.trim();
    void (async () => {
      try {
        const next = await addQueueEntry({ source: "deezer", title, artist }, token);
        applyState(next);
        deezerTitle.value = "";
        deezerArtist.value = "";
        flashMessage(deezerMessage, "Ajouté à la file.");
      } catch (error) {
        flashMessage(deezerMessage, errorMessage(error));
      }
    })();
  });

  /* -------------------------------------------------------------- liaison */
  const link = new QueueLink(token === undefined ? {} : { token });
  link.onStatus(onStatus);
  link.onState(applyState);

  void fetchQueueState(token)
    .then(applyState)
    .catch(() => {
      // Le WebSocket prendra le relais dès qu'une connexion aboutit.
    });
}
