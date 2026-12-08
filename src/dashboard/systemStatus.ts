/**
 * État du système en langage clair.
 *
 * La carte « État du système » du dashboard répond à trois questions : y a-t-il
 * un lecteur, le son du PC arrive-t-il, et l'écran de show est-il connecté ?
 * Cette lecture est une fonction pure de l'état publié par le show, pour rester
 * testable sans navigateur et sans horloge implicite.
 */

export type SystemTone = "good" | "warn" | "bad" | "off";

export interface SystemFact {
  /** Réponse courte, lisible seule. */
  value: string;
  /** Précision utile : source, débit, morceau. */
  note: string;
  tone: SystemTone;
}

export interface SystemReport {
  player: SystemFact;
  capture: SystemFact;
  projector: SystemFact;
  overall: { label: string; tone: SystemTone };
}

export interface SystemInput {
  /** Instant de lecture, en millisecondes epoch. */
  now: number;
  /** Vrai quand le dashboard reçoit encore l'état de l'écran de show. */
  linkAlive: boolean;
  playerSource: string;
  playerTitle: string;
  captureOpen: boolean;
  captureRate: number;
  /** Dernier message de capture reçu, 0 si aucun. */
  captureLastAt: number;
  rms: number;
  showFps: number;
}

/** En dessous, on considère que le PC n'envoie plus de son. */
export const SILENCE_RMS = 0.004;
/** Au-delà, la capture est ouverte mais ne publie plus rien. */
export const CAPTURE_STALE_MS = 2000;

function fact(value: string, note: string, tone: SystemTone): SystemFact {
  return { value, note, tone };
}

function severity(tone: SystemTone): number {
  if (tone === "bad") return 3;
  if (tone === "off") return 2;
  if (tone === "warn") return 1;
  return 0;
}

function worstTone(facts: SystemFact[]): SystemTone {
  return facts.reduce<SystemTone>(
    (worst, entry) => (severity(entry.tone) > severity(worst) ? entry.tone : worst),
    "good",
  );
}

function overallFor(tone: SystemTone): { label: string; tone: SystemTone } {
  if (tone === "good") return { label: "Tout est prêt", tone };
  if (tone === "warn") return { label: "À vérifier", tone };
  if (tone === "off") return { label: "Écran de show injoignable", tone };
  return { label: "Un problème à corriger", tone };
}

/** Traduit l'état technique du show en trois constats utilisateur. */
export function systemReport(input: SystemInput): SystemReport {
  let player: SystemFact;
  if (!input.linkAlive) {
    player = fact("Inconnu", "aucun signe de l'écran de show", "off");
  } else if (input.playerSource === "" && input.playerTitle === "") {
    player = fact("Aucun lecteur détecté", "ouvre Spotify, Deezer, VLC ou un autre lecteur", "warn");
  } else if (input.playerTitle === "") {
    player = fact("Lecteur prêt", `${input.playerSource} · aucun morceau en lecture`, "good");
  } else {
    player = fact("Lecteur détecté", `${input.playerSource} · ${input.playerTitle}`, "good");
  }

  let capture: SystemFact;
  if (!input.linkAlive) {
    capture = fact("Inconnue", "aucun signe de l'écran de show", "off");
  } else if (!input.captureOpen) {
    capture = fact("Fermée", "le show n'écoute pas le son du PC", "warn");
  } else if (input.captureLastAt > 0 && input.now - input.captureLastAt > CAPTURE_STALE_MS) {
    const seconds = Math.max(1, Math.round((input.now - input.captureLastAt) / 1000));
    capture = fact("Ouverte, sans signal", `plus rien depuis ${seconds} s`, "warn");
  } else if (input.rms < SILENCE_RMS) {
    capture = fact("Ouverte, silence", "rien n'arrive du PC", "warn");
  } else {
    capture = fact("Le son du PC arrive", `${input.captureRate.toFixed(1)} messages/s`, "good");
  }

  let projector: SystemFact;
  if (!input.linkAlive) {
    projector = fact("Aucun écran connecté", "ouvre l'écran de show, puis relance le plein écran", "bad");
  } else if (input.showFps <= 0) {
    projector = fact("En attente d'images", "le show vient de se connecter", "warn");
  } else if (input.showFps < 24) {
    projector = fact("Saccadé", `${input.showFps.toFixed(0)} images/s`, "bad");
  } else if (input.showFps < 40) {
    projector = fact("Un peu juste", `${input.showFps.toFixed(0)} images/s`, "warn");
  } else {
    projector = fact("Projecteur connecté", `${input.showFps.toFixed(0)} images/s`, "good");
  }

  const facts = [player, capture, projector];
  // Sans liaison, les deux autres constats sont « inconnus » : le message le
  // plus utile reste que l'écran de show est injoignable.
  const tone = input.linkAlive ? worstTone(facts) : "off";
  return { player, capture, projector, overall: overallFor(tone) };
}
