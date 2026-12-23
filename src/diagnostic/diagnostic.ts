/**
 * Lecture d'un diagnostic en langage clair.
 *
 * Le serveur publie `/api/health` sous forme de contrôles techniques
 * (`{ id, ok, detail }`). Cette page les traduit en constats lisibles : ce qui
 * cloche, pourquoi, et le geste qui a une chance de le corriger. Toute la
 * logique est une fonction pure du rapport et de l'état du show, pour rester
 * testable sans navigateur.
 */

export type DiagnosticTone = "good" | "warn" | "bad" | "pending";

export interface HealthCheck {
  id: string;
  ok: boolean;
  detail?: string;
  remediation?: string;
}

export interface HealthReport {
  ok?: boolean;
  checks?: HealthCheck[];
  version?: string;
  platform?: { system?: string; release?: string };
  backends?: {
    media?: { name?: string; available?: boolean; detail?: string };
    capture?: { name?: string; available?: boolean; detail?: string; error?: string };
  };
  tools?: { ffmpeg?: boolean; ffprobe?: boolean };
  formats?: string[];
  workers?: number;
  library?: { configured?: boolean; ok?: boolean };
}

/** État minimal de l'écran de show, utile pour lecteur et capture. */
export interface ShowFacts {
  linkAlive: boolean;
  playerSource: string;
  playerTitle: string;
  captureOpen: boolean;
  captureError: string;
}

export type DiagnosticActionKind = "retry" | "link";

export interface DiagnosticAction {
  label: string;
  kind: DiagnosticActionKind;
  /** Renseigné seulement pour un lien. */
  href?: string;
}

export interface DiagnosticRow {
  id: string;
  label: string;
  tone: DiagnosticTone;
  /** Constat court, lisible seul. */
  value: string;
  /** Cause probable et conséquence, en français courant. */
  cause: string;
  action: DiagnosticAction | null;
}

export interface DiagnosticView {
  tone: DiagnosticTone;
  summary: string;
  rows: DiagnosticRow[];
}

const RETRY: DiagnosticAction = { label: "Réessayer", kind: "retry" };

const LABELS: Record<string, string> = {
  version: "Version",
  platform: "Système",
  ffmpeg: "ffmpeg",
  ffprobe: "ffprobe",
  "session-dir": "Dossier de session",
  "cache-dir": "Dossier de cache",
  "music-dir": "Dossier de musique",
  "disk-space": "Espace disque",
  "media-backend": "Lecteur multimédia",
  "capture-backend": "Capture audio (parec/PulseAudio)",
  "analysis-workers": "Workers d'analyse",
};

function toneFor(ok: boolean): DiagnosticTone {
  return ok ? "good" : "bad";
}

function link(label: string, href: string): DiagnosticAction {
  return { label, kind: "link", href };
}

/** Geste de correction propre à chaque contrôle du serveur. */
function actionFor(checkId: string, ok: boolean): DiagnosticAction | null {
  if (ok) return null;
  switch (checkId) {
    case "ffmpeg":
    case "ffprobe":
      return link("Voir comment installer", "https://ffmpeg.org/download.html");
    case "session-dir":
    case "cache-dir":
      return link("Ouvrir les réglages", "/dashboard#advanced-settings");
    case "music-dir":
      return link("Choisir un dossier", "/bienvenue");
    case "disk-space":
      return link("Vider le cache", "/dashboard#panel-cache");
    case "media-backend":
      return RETRY;
    case "capture-backend":
      return link("Ouvrir l'audio en direct", "/dashboard#panel-audio");
    default:
      return RETRY;
  }
}

function causeFor(check: HealthCheck): string {
  const remediation = check.remediation?.trim();
  if (remediation !== undefined && remediation !== "") return remediation;
  return "Ce contrôle a échoué. Réessaie, puis relance l'assistant si le problème reste.";
}

function rowFromCheck(check: HealthCheck, detailOverride?: string): DiagnosticRow {
  const label = LABELS[check.id] ?? check.id;
  const detail = detailOverride ?? check.detail?.trim() ?? "";
  return {
    id: check.id,
    label,
    tone: toneFor(check.ok),
    value: check.ok ? (detail === "" ? "OK" : detail) : "Échec",
    cause: check.ok
      ? detail === ""
        ? "Rien à signaler."
        : detail
      : causeFor(check),
    action: actionFor(check.id, check.ok),
  };
}

function serverRow(): DiagnosticRow {
  return {
    id: "server",
    label: "Serveur",
    tone: "bad",
    value: "Injoignable",
    cause:
      "Le serveur d'analyse ne répond pas. Le port est peut-être déjà pris par un autre " +
      "programme, ou Night Light n'est pas lancé. Ferme l'autre programme ou change le " +
      "port dans les réglages, puis relance Night Light.",
    action: RETRY,
  };
}

/**
 * Ligne d'attente du premier rapport.
 *
 * Sans elle, l'écran affichait « Serveur injoignable » avant même d'avoir
 * essayé : sur une machine lente, ce faux constat masquait le vrai diagnostic.
 */
function pendingRow(): DiagnosticRow {
  return {
    id: "serveur-en-cours",
    label: "Serveur",
    tone: "pending",
    value: "Interrogation…",
    cause: "Le diagnostic du serveur est en cours de lecture.",
    action: null,
  };
}

function decodingRow(report: HealthReport): DiagnosticRow {
  const ffmpeg = report.tools?.ffmpeg === true;
  const ffprobe = report.tools?.ffprobe === true;
  const formats = report.formats?.join(", ") ?? "les formats courants";
  if (ffmpeg && ffprobe) {
    return {
      id: "decoding",
      label: "Décodage des fichiers",
      tone: "good",
      value: formats,
      cause: `Les fichiers ${formats} sont décodables avec ffmpeg et ffprobe.`,
      action: null,
    };
  }
  return {
    id: "decoding",
    label: "Décodage des fichiers",
    tone: "bad",
    value: "Outils manquants",
    cause:
      "Sans ffmpeg et ffprobe, un fichier peut ne pas être décodable et l'analyse " +
      "échouera. Installe ces outils, puis choisis à nouveau le morceau.",
    action: link("Choisir un autre fichier", "/dashboard#panel-source"),
  };
}

function playerRow(show: ShowFacts | null): DiagnosticRow {
  if (show === null || !show.linkAlive) {
    return {
      id: "player",
      label: "Lecteur actif",
      tone: "warn",
      value: "Inconnu",
      cause:
        "L'écran de show ne répond pas : impossible de savoir si un lecteur joue. " +
        "Ouvre l'écran de show pour que la détection reprenne.",
      action: link("Ouvrir l'écran de show", "/"),
    };
  }
  if (show.playerSource === "" && show.playerTitle === "") {
    return {
      id: "player",
      label: "Lecteur actif",
      tone: "bad",
      value: "Aucun lecteur détecté",
      cause:
        "Ouvre Spotify, Deezer, VLC ou un autre lecteur, puis lance un morceau. " +
        "Night Light lit ensuite le titre et la position pour caler le show.",
      action: link("Ouvrir l'état du système", "/dashboard#panel-system"),
    };
  }
  const lecture = show.playerTitle === "" ? "aucun morceau en lecture" : show.playerTitle;
  return {
    id: "player",
    label: "Lecteur actif",
    tone: "good",
    value: "Détecté",
    cause: `${show.playerSource} · ${lecture}`,
    action: null,
  };
}

function captureRow(report: HealthReport, show: ShowFacts | null): DiagnosticRow {
  const backend = report.backends?.capture;
  const backendError = (backend?.error ?? show?.captureError ?? "").trim();
  const backendDetail = (backend?.detail ?? "").trim();
  if (backend?.available === false || backendError !== "") {
    const clue = backendError !== "" ? backendError : backendDetail;
    return {
      id: "capture",
      label: "Capture audio du show",
      tone: "bad",
      value: "Indisponible",
      cause:
        "Le son du PC n'arrive pas au show." +
        (clue === "" ? "" : ` ${clue}`) +
        " Vérifie le périphérique de sortie et les permissions, puis réessaie.",
      action: link("Ouvrir l'audio en direct", "/dashboard#panel-audio"),
    };
  }
  if (show !== null && show.linkAlive && !show.captureOpen) {
    return {
      id: "capture",
      label: "Capture audio du show",
      tone: "warn",
      value: "Fermée",
      cause: "Le show n'écoute pas le son du PC : ouvre la capture depuis le tableau de bord.",
      action: link("Ouvrir l'audio en direct", "/dashboard#panel-audio"),
    };
  }
  return {
    id: "capture",
    label: "Capture audio du show",
    tone: "good",
    value: "Disponible",
    cause: backend?.detail?.trim() || "Le son du PC peut être capté.",
    action: null,
  };
}

function worst(rows: DiagnosticRow[]): DiagnosticTone {
  let tone: DiagnosticTone = "good";
  for (const row of rows) {
    if (row.tone === "bad") return "bad";
    if (row.tone === "warn") tone = "warn";
  }
  return tone;
}

function summaryFor(tone: DiagnosticTone, failures: number): string {
  if (tone === "pending") return "Lecture du diagnostic en cours.";
  if (tone === "good") return "Tout est en ordre : le show peut jouer.";
  if (tone === "warn") return "Quelques points à vérifier, sans blocage.";
  const suffix = failures > 1 ? `${failures} points à corriger` : "un point à corriger";
  return `Le show ne peut pas tout faire : ${suffix}.`;
}

/**
 * Construit la vue du diagnostic.
 *
 * `report` vaut `null` quand `/api/health` est injoignable : c'est le seul
 * moyen honnête de couvrir un port occupé depuis le navigateur, puisque le
 * serveur n'a alors plus de page à servir.
 */
export function diagnosticView(
  report: HealthReport | null,
  show: ShowFacts | null,
  options: { loading?: boolean } = {},
): DiagnosticView {
  if (report === null) {
    // Premier rapport pas encore arrivé : on annonce l'attente, pas une panne.
    if (options.loading === true) {
      return {
        tone: "pending",
        summary: summaryFor("pending", 0),
        rows: [pendingRow()],
      };
    }
    const rows = [serverRow()];
    if (show !== null) rows.push(playerRow(show), captureRow({}, show));
    return {
      tone: "bad",
      summary: summaryFor("bad", 1),
      rows,
    };
  }

  const checks = Array.isArray(report.checks) ? report.checks : [];
  const rows = checks.map((check) => rowFromCheck(check));
  // Un backend peut être indisponible sans que le contrôle générique du
  // serveur passe à l'échec : la page le signale quand même.
  const media = report.backends?.media;
  const mediaCheckedByServer = checks.some((check) => check.id === "media-backend");
  if (media?.available === false && !mediaCheckedByServer) {
    rows.push({
      id: "media",
      label: "Lecteur multimédia",
      tone: "bad",
      value: "Indisponible",
      cause:
        media.detail?.trim() ||
        "Aucun lecteur multimédia n'est joignable. Ouvre ton lecteur puis réessaie.",
      action: RETRY,
    });
  }
  rows.push(playerRow(show));
  rows.push(captureRow(report, show));
  rows.push(decodingRow(report));

  const tone = worst(rows);
  const failures = rows.filter((row) => row.tone === "bad").length;
  return { tone, summary: summaryFor(tone, failures), rows };
}
