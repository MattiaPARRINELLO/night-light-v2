/**
 * Bibliothèque locale du tableau de bord.
 *
 * Recherche, file d'attente, historique et cache. La file d'attente est possédée
 * par le serveur : elle est lue au démarrage puis suivie en temps réel par
 * `QueueLink`. L'historique et le cache viennent aussi du serveur.
 */

import {
  ApiError,
  clearHistory,
  fetchCache,
  fetchHistory,
  fetchLibrary,
  fetchLibraryProgress,
  purgeCache,
  updateLibraryMetadata,
  type CacheReport,
  type HistoryEntry,
  type LibraryTrack,
} from "../core/api";
import {
  QueueLink,
  addQueueEntry,
  clearQueue,
  fetchQueueState,
  moveQueueEntry,
  playQueueEntry,
  removeQueueEntry,
  type PreparationState,
  type QueueEntry,
  type QueueState,
} from "../shared/queue";
import { fmtTime } from "./format";

export interface LibraryContext {
  /** Analyse et envoie un morceau au show (historique). Rejette en cas d'échec. */
  play(track: { path: string; title: string; artist: string }): Promise<void>;
}

const PREPARATION_LABELS: Record<PreparationState, string> = {
  pending: "En attente",
  preparing: "Préparation",
  ready: "Prêt",
  error: "Erreur",
};

const PREPARATION_TONES: Record<PreparationState, string> = {
  pending: "",
  preparing: "is-warn",
  ready: "is-good",
  error: "is-bad",
};

function element(id: string): HTMLElement | null {
  return document.getElementById(id);
}

function fmtBytes(value: number): string {
  if (value < 1024) return `${value} o`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} Ko`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} Mo`;
  return `${(value / 1024 ** 3).toFixed(2)} Go`;
}

function button(label: string, title: string, handler: () => void): HTMLButtonElement {
  const node = document.createElement("button");
  node.type = "button";
  node.className = "btn btn-mini";
  node.textContent = label;
  node.title = title;
  node.addEventListener("click", handler);
  return node;
}

function emptyRow(text: string): HTMLLIElement {
  const item = document.createElement("li");
  item.className = "library-empty";
  item.textContent = text;
  return item;
}

export function installLibrary(context: LibraryContext): void {
  const results = element("library-results");
  if (results === null) return;
  const queueList = element("library-queue");
  const queueCount = element("queue-local-count");
  const queueClear = element("queue-local-clear") as HTMLButtonElement | null;
  const historyList = element("library-history");
  const cacheList = element("cache-list");
  const status = element("library-status");
  const message = element("library-message");
  const search = element("library-search") as HTMLInputElement | null;
  const refresh = element("library-refresh") as HTMLButtonElement | null;
  const editDialog = element("library-edit") as HTMLDialogElement | null;
  const editForm = element("library-edit-form") as HTMLFormElement | null;
  const editTitle = element("library-edit-title") as HTMLInputElement | null;
  const editArtist = element("library-edit-artist") as HTMLInputElement | null;
  const editAlbum = element("library-edit-album") as HTMLInputElement | null;
  const editPath = element("library-edit-path");
  const editError = element("library-edit-error");

  let queueState: QueueState | null = null;
  let queueUnavailable = false;
  let tracks: LibraryTrack[] = [];
  let searchGeneration = 0;
  let progressTimer: number | null = null;
  let editing: LibraryTrack | null = null;

  const isAborted = (error: unknown): boolean =>
    error instanceof ApiError && error.code === "aborted";

  const say = (text: string, tone: "neutral" | "bad" | "good" = "neutral"): void => {
    if (message === null) return;
    message.textContent = text;
    message.className = `note library-message${tone === "neutral" ? "" : ` is-${tone}`}`;
  };

  const sayUnconfigured = (): void => {
    if (message === null) return;
    message.className = "note library-message is-bad";
    message.replaceChildren(
      document.createTextNode(
        "Aucun dossier de musique configuré. Ouvre État du système puis Relancer l'assistant, ou ",
      ),
    );
    const link = document.createElement("a");
    link.href = "/bienvenue";
    link.textContent = "ouvrir l'assistant";
    message.append(link, document.createTextNode("."));
  };

  const setSearchEnabled = (enabled: boolean): void => {
    if (search !== null) search.disabled = !enabled;
    if (refresh !== null) refresh.disabled = !enabled;
  };

  const errorText = (error: unknown): string =>
    error instanceof ApiError ? error.message : "Action impossible, réessaie.";

  const openEditor = (track: LibraryTrack): void => {
    if (editDialog === null || editTitle === null) return;
    editing = track;
    editTitle.value = track.title;
    if (editArtist !== null) editArtist.value = track.artist;
    if (editAlbum !== null) editAlbum.value = track.album;
    if (editPath !== null) editPath.textContent = track.path;
    if (editError !== null) {
      editError.textContent = "";
      editError.hidden = true;
    }
    editDialog.showModal();
  };

  const closeEditor = (): void => {
    editing = null;
    editDialog?.close();
  };

  const saveEditor = async (): Promise<void> => {
    const track = editing;
    if (track === null || editTitle === null) return;
    const title = editTitle.value.trim();
    if (title === "") {
      if (editError !== null) {
        editError.textContent = "Le titre ne peut pas être vide.";
        editError.hidden = false;
      }
      return;
    }
    try {
      await updateLibraryMetadata(track.path, {
        title,
        artist: editArtist?.value.trim() ?? "",
        album: editAlbum?.value.trim() ?? "",
      });
      closeEditor();
      say("Métadonnées corrigées.", "good");
      void loadLibrary();
    } catch (error) {
      if (editError === null) return;
      editError.textContent = errorText(error);
      editError.hidden = false;
    }
  };

  const renderQueue = (): void => {
    if (queueList === null) return;
    const entries = queueState?.queue ?? [];
    queueList.replaceChildren();
    if (queueCount !== null) queueCount.textContent = String(entries.length);
    if (queueClear !== null) {
      queueClear.disabled = queueUnavailable || entries.length === 0;
      queueClear.title =
        queueUnavailable
          ? "File indisponible : le serveur ne répond pas."
          : entries.length === 0
            ? "La file est vide."
            : "Vider toute la file d'attente (confirmation demandée).";
    }
    if (entries.length === 0) {
      queueList.append(
        emptyRow(
          queueUnavailable
            ? "File indisponible : le serveur ne répond pas."
            : "La file est vide. Ajoute un morceau depuis la bibliothèque.",
        ),
      );
      return;
    }
    entries.forEach((entry, index) => {
      const row = document.createElement("li");
      row.className = "library-row";
      const label = document.createElement("span");
      label.className = "library-row-label";
      label.textContent = `${index + 1}. ${entry.artist || "Artiste inconnu"} · ${entry.title}`;
      const badge = document.createElement("span");
      badge.className = "tag library-badge";
      const tone = PREPARATION_TONES[entry.preparation];
      if (tone !== "") badge.classList.add(tone);
      badge.textContent = PREPARATION_LABELS[entry.preparation];
      if (entry.preparationError !== "") badge.title = entry.preparationError;
      const actions = document.createElement("span");
      actions.className = "library-row-actions";
      const up = button("↑", "Monter", () => void moveEntry(entry.id, index - 1));
      if (index === 0) up.disabled = true;
      const down = button("↓", "Descendre", () => void moveEntry(entry.id, index + 1));
      if (index === entries.length - 1) down.disabled = true;
      actions.append(
        button("Lire", "Lire ce morceau", () => void playEntry(entry.id)),
        up,
        down,
        button("×", "Retirer de la file", () => void removeEntry(entry.id)),
      );
      row.append(label, badge, actions);
      queueList.append(row);
    });
  };

  const applyQueueState = (state: QueueState): void => {
    if (queueState !== null && state.revision < queueState.revision) return;
    queueState = state;
    queueUnavailable = false;
    renderQueue();
  };

  const loadQueueState = async (): Promise<void> => {
    try {
      applyQueueState(await fetchQueueState());
    } catch {
      queueUnavailable = true;
      renderQueue();
    }
  };

  const findLibraryEntry = (state: QueueState, path: string): QueueEntry | undefined => {
    const pending = state.queue.find(
      (entry) => entry.source === "library" && entry.path === path,
    );
    if (pending !== undefined) return pending;
    const current = state.current;
    return current !== null && current.source === "library" && current.path === path
      ? current
      : undefined;
  };

  const playEntry = async (id: string): Promise<void> => {
    try {
      applyQueueState(await playQueueEntry(id));
    } catch (error) {
      say(errorText(error), "bad");
    }
  };

  const moveEntry = async (id: string, target: number): Promise<void> => {
    try {
      applyQueueState(await moveQueueEntry(id, target));
    } catch (error) {
      say(errorText(error), "bad");
    }
  };

  const removeEntry = async (id: string): Promise<void> => {
    try {
      applyQueueState(await removeQueueEntry(id));
    } catch (error) {
      say(errorText(error), "bad");
    }
  };

  const clearLocalQueue = async (): Promise<void> => {
    if ((queueState?.queue.length ?? 0) === 0) return;
    if (!window.confirm("Vider toute la file d'attente ?")) return;
    try {
      applyQueueState(await clearQueue());
      say("File d'attente vidée.", "good");
    } catch (error) {
      say(errorText(error), "bad");
    }
  };

  const addToQueue = async (track: LibraryTrack): Promise<void> => {
    const before = queueState;
    try {
      const after = await addQueueEntry({
        source: "library",
        path: track.path,
        title: track.title,
        artist: track.artist,
        album: track.album,
        durationSec: track.durationSec,
        coverUrl: `/api/library/cover?path=${encodeURIComponent(track.path)}`,
      });
      applyQueueState(after);
      const duplicate = before !== null && after.revision === before.revision;
      say(duplicate ? "Ce morceau est déjà dans la file." : "Ajouté à la file.", duplicate ? "neutral" : "good");
    } catch (error) {
      say(errorText(error), "bad");
    }
  };

  const playTrack = async (track: LibraryTrack): Promise<void> => {
    say(`Ajout de ${track.title}…`);
    try {
      const after = await addQueueEntry({
        source: "library",
        path: track.path,
        title: track.title,
        artist: track.artist,
        album: track.album,
        durationSec: track.durationSec,
        coverUrl: `/api/library/cover?path=${encodeURIComponent(track.path)}`,
      });
      applyQueueState(after);
      const entry = findLibraryEntry(after, track.path);
      if (entry === undefined) {
        say("Ce morceau est introuvable dans la file.", "bad");
        return;
      }
      applyQueueState(await playQueueEntry(entry.id));
      say(`En cours : ${track.artist || "Artiste inconnu"} · ${track.title}`, "good");
      void loadHistory();
    } catch (error) {
      say(errorText(error), "bad");
    }
  };

  const renderResults = (): void => {
    results.replaceChildren();
    if (tracks.length === 0) {
      results.append(emptyRow("Aucun morceau trouvé."));
      return;
    }
    for (const track of tracks) {
      const row = document.createElement("li");
      row.className = "library-row";
      const label = document.createElement("span");
      label.className = "library-row-label";
      const artist = track.artist || "Artiste inconnu";
      const album = track.album === "" ? "" : ` · ${track.album}`;
      label.textContent = `${artist} · ${track.title}${album}`;
      const actions = document.createElement("span");
      actions.className = "library-row-actions";
      const duration = document.createElement("span");
      duration.className = "library-duration";
      duration.textContent = track.durationSec > 0 ? fmtTime(track.durationSec) : track.format;
      actions.append(
        duration,
        button("Corriger", "Corriger les métadonnées", () => openEditor(track)),
        button("Ajouter", "Ajouter à la file", () => void addToQueue(track)),
        button("Lire", "Lire ce morceau", () => void playTrack(track)),
      );
      row.append(label, actions);
      results.append(row);
    }
  };

  const stopProgress = (): void => {
    if (progressTimer === null) return;
    window.clearInterval(progressTimer);
    progressTimer = null;
  };

  /**
   * Suit l'avancement du scan le temps que la requête de bibliothèque réponde.
   * Une requête lancée pendant un autre scan affiche l'avancement de celui-ci,
   * ce qui reste préférable à un libellé figé.
   */
  const followProgress = (generation: number): void => {
    if (status === null) return;
    const tick = async (): Promise<void> => {
      if (generation !== searchGeneration) return;
      try {
        const progress = await fetchLibraryProgress();
        if (generation !== searchGeneration) return;
        if (progress.running && progress.total > 0 && status !== null) {
          status.textContent = `Analyse ${progress.scanned} / ${progress.total}`;
        }
      } catch {
        // L'échec du scan principal porte déjà le message utile.
      }
    };
    void tick();
    progressTimer = window.setInterval(() => void tick(), 400);
  };

  const loadLibrary = async (): Promise<void> => {
    const query = search?.value.trim() ?? "";
    const generation = ++searchGeneration;
    stopProgress();
    if (status !== null) status.textContent = "Recherche…";
    followProgress(generation);
    try {
      const library = await fetchLibrary(query);
      if (generation !== searchGeneration) return;
      tracks = library.items;
      setSearchEnabled(true);
      if (status !== null) {
        status.textContent = library.truncated
          ? `${library.count} morceaux (partiel)`
          : `${library.count} morceaux`;
      }
      renderResults();
    } catch (error) {
      if (generation !== searchGeneration) return;
      tracks = [];
      results.replaceChildren();
      const text = errorText(error);
      if (status !== null) status.textContent = "Indisponible";
      if (text.includes("dossier de musique")) {
        setSearchEnabled(false);
        sayUnconfigured();
      } else {
        say(text, "bad");
      }
    } finally {
      if (generation === searchGeneration) stopProgress();
    }
  };

  const loadHistory = async (): Promise<void> => {
    if (historyList === null) return;
    try {
      const items = await fetchHistory();
      historyList.replaceChildren();
      if (items.length === 0) {
        historyList.append(emptyRow("Aucun morceau joué pour l'instant."));
        return;
      }
      for (const entry of items) {
        historyList.append(historyRow(entry));
      }
    } catch (error) {
      historyList.replaceChildren(emptyRow(errorText(error)));
    }
  };

  const historyRow = (entry: HistoryEntry): HTMLLIElement => {
    const row = document.createElement("li");
    row.className = "library-row";
    const label = document.createElement("span");
    label.className = "library-row-label";
    const when = new Date(entry.playedAt * 1000).toLocaleString("fr-FR", {
      dateStyle: "short",
      timeStyle: "short",
    });
    label.textContent = `${entry.artist || "Artiste inconnu"} · ${entry.title} · ${when}`;
    const actions = document.createElement("span");
    actions.className = "library-row-actions";
    actions.append(
      button("Rejouer", "Rejouer ce morceau", async () => {
        say(`Analyse de ${entry.title}…`);
        try {
          await context.play(entry);
          say(`En cours : ${entry.artist || "Artiste inconnu"} · ${entry.title}`, "good");
          void loadHistory();
        } catch (error) {
          if (isAborted(error)) return;
          say(errorText(error), "bad");
        }
      }),
    );
    row.append(label, actions);
    return row;
  };

  const renderCache = (report: CacheReport): void => {
    if (cacheList === null) return;
    cacheList.replaceChildren();
    for (const category of report.categories) {
      const row = document.createElement("li");
      row.className = "library-row";
      const label = document.createElement("span");
      label.className = "library-row-label";
      const count =
        category.id === "audio"
          ? `${category.entries} morceau${category.entries === 1 ? "" : "x"}`
          : `${category.files} fichier${category.files === 1 ? "" : "s"}`;
      label.textContent = `${category.label} · ${count} · ${fmtBytes(category.bytes)}`;
      const actions = document.createElement("span");
      actions.className = "library-row-actions";
      actions.append(
        button("Purger", `Purger ${category.label.toLowerCase()}`, () => {
          if (!window.confirm(`Purger « ${category.label} » ? Cette action est définitive.`)) return;
          void purge(category.id);
        }),
      );
      row.append(label, actions);
      cacheList.append(row);
    }
    const total = element("cache-total");
    if (total !== null) total.textContent = `Total : ${fmtBytes(report.totalBytes)}`;
  };

  const loadCache = async (): Promise<void> => {
    try {
      renderCache(await fetchCache());
    } catch (error) {
      if (cacheList !== null) cacheList.replaceChildren(emptyRow(errorText(error)));
    }
  };

  const purge = async (target: string): Promise<void> => {
    try {
      const report = await purgeCache(target);
      renderCache(report);
      say("Cache purgé.", "good");
    } catch (error) {
      say(errorText(error), "bad");
      // Une purge partielle laisse des fichiers supprimés : l'inventaire affiché
      // doit refléter l'état réel avant une nouvelle tentative.
      void loadCache();
    }
  };

  search?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void loadLibrary();
    }
  });
  editForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    void saveEditor();
  });
  element("library-edit-cancel")?.addEventListener("click", () => closeEditor());
  element("library-edit-save")?.addEventListener("click", () => void saveEditor());
  editDialog?.addEventListener("cancel", () => {
    editing = null;
  });
  refresh?.addEventListener("click", () => void loadLibrary());
  queueClear?.addEventListener("click", () => void clearLocalQueue());
  element("history-clear")?.addEventListener("click", () => {
    if (!window.confirm("Effacer tout l'historique des morceaux joués ?")) return;
    void clearHistory()
      .then(() => {
        say("Historique effacé.", "good");
        return loadHistory();
      })
      .catch((error: unknown) => say(errorText(error), "bad"));
  });
  element("cache-purge-all")?.addEventListener("click", () => {
    if (!window.confirm("Purger tout le cache ? Cette action est définitive.")) return;
    void purge("all");
  });

  renderQueue();
  const queueLink = new QueueLink();
  queueLink.onState(applyQueueState);
  void loadQueueState();
  if (historyList !== null) historyList.append(emptyRow("Chargement de l'historique…"));
  if (cacheList !== null) cacheList.append(emptyRow("Chargement du cache…"));
  void loadLibrary();
  void loadHistory();
  void loadCache();
}
