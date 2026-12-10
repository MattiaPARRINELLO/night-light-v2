/**
 * Traduction du diagnostic serveur en constats actionnables.
 *
 * Ces tests couvrent les six pannes de l'issue #205 : ffmpeg absent, cache non
 * inscriptible, lecteur non détecté, capture audio indisponible, port occupé et
 * fichier non décodable. Ils vérifient aussi qu'aucune ligne en échec ne reste
 * sans action réelle.
 */

import { describe, expect, test } from "bun:test";

import {
  diagnosticView,
  type HealthCheck,
  type HealthReport,
  type ShowFacts,
} from "../../src/diagnostic/diagnostic";

function check(id: string, ok: boolean, detail = "", remediation?: string): HealthCheck {
  const entry: HealthCheck = { id, ok, detail };
  if (!ok && remediation !== undefined) entry.remediation = remediation;
  return entry;
}

function report(checks: HealthCheck[], extra: Partial<HealthReport> = {}): HealthReport {
  return { ok: checks.every((entry) => entry.ok), checks, ...extra };
}

const showReady: ShowFacts = {
  linkAlive: true,
  playerSource: "Spotify",
  playerTitle: "Get Lucky",
  captureOpen: true,
  captureError: "",
};

function row(view: ReturnType<typeof diagnosticView>, id: string) {
  const found = view.rows.find((entry) => entry.id === id);
  if (found === undefined) throw new Error(`ligne ${id} absente`);
  return found;
}

describe("diagnostic en français", () => {
  test("le premier rapport en attente n'annonce pas une panne", () => {
    const attente = diagnosticView(null, showReady, { loading: true });
    expect(attente.tone).toBe("pending");
    expect(attente.rows).toHaveLength(1);
    expect(attente.rows[0]?.tone).toBe("pending");
    // Un rapport réellement absent reste une panne, avec l'action de relance.
    const absent = diagnosticView(null, showReady);
    expect(absent.tone).toBe("bad");
    expect(row(absent, "server").value).toBe("Injoignable");
  });

  test("ffmpeg absent expose une cause et une action", () => {
    const view = diagnosticView(
      report([
        check("ffmpeg", false, "introuvable", "Installe ffmpeg et relance Night Light."),
        check("ffprobe", false, "introuvable", "Installe ffprobe."),
      ]),
      showReady,
    );
    const ffmpeg = row(view, "ffmpeg");
    expect(ffmpeg.label).toBe("ffmpeg");
    expect(ffmpeg.tone).toBe("bad");
    expect(ffmpeg.cause).toContain("Installe ffmpeg");
    expect(ffmpeg.action?.kind).toBe("link");
    expect(ffmpeg.action?.href).toContain("ffmpeg.org");
  });

  test("cache non inscriptible renvoie vers les réglages", () => {
    const view = diagnosticView(
      report([
        check("cache-dir", false, "/tmp/cache", "Choisis un dossier de cache inscriptible."),
      ]),
      showReady,
    );
    const cache = row(view, "cache-dir");
    expect(cache.label).toBe("Dossier de cache");
    expect(cache.cause).toContain("dossier de cache inscriptible");
    expect(cache.action).toEqual({
      label: "Ouvrir les réglages",
      kind: "link",
      href: "/dashboard#advanced-settings",
    });
  });

  test("lecteur non détecté donne un geste, lecteur détecté rassure", () => {
    const absent = diagnosticView(
      report([]),
      { ...showReady, playerSource: "", playerTitle: "" },
    );
    expect(row(absent, "player").tone).toBe("bad");
    expect(row(absent, "player").value).toBe("Aucun lecteur détecté");
    expect(row(absent, "player").action?.href).toBe("/dashboard#panel-system");

    const present = diagnosticView(report([]), showReady);
    expect(row(present, "player").tone).toBe("good");
    expect(row(present, "player").cause).toContain("Get Lucky");
    expect(row(present, "player").action).toBeNull();
  });

  test("capture indisponible remonte l'erreur brute et ouvre l'audio", () => {
    const view = diagnosticView(
      report([], {
        backends: {
          media: { name: "mpris", available: true },
          capture: { name: "pulse", available: false, detail: "périphérique occupé" },
        },
      }),
      { ...showReady, captureOpen: false },
    );
    const capture = row(view, "capture");
    expect(capture.tone).toBe("bad");
    expect(capture.cause).toContain("périphérique occupé");
    expect(capture.action?.href).toBe("/dashboard#panel-audio");
  });

  test("port occupé se lit comme un serveur injoignable, sans bouton factice", () => {
    const view = diagnosticView(null, showReady);
    expect(view.tone).toBe("bad");
    const server = row(view, "server");
    expect(server.cause).toContain("port");
    expect(server.action).toEqual({ label: "Réessayer", kind: "retry" });
    expect(view.summary).toContain("point à corriger");
  });

  test("fichier non décodable dépend de ffmpeg et ffprobe", () => {
    const casse = diagnosticView(
      report([], { tools: { ffmpeg: false, ffprobe: false }, formats: ["mp3", "flac"] }),
      showReady,
    );
    expect(row(casse, "decoding").tone).toBe("bad");
    expect(row(casse, "decoding").cause).toContain("ne pas être décodable");
    expect(row(casse, "decoding").action?.href).toBe("/dashboard#panel-source");

    const sain = diagnosticView(
      report([], { tools: { ffmpeg: true, ffprobe: true }, formats: ["mp3", "flac"] }),
      showReady,
    );
    expect(row(sain, "decoding").tone).toBe("good");
    expect(row(sain, "decoding").action).toBeNull();
  });

  test("chaque ligne en échec porte une action réelle", () => {
    const view = diagnosticView(
      report([
        check("ffmpeg", false, "introuvable"),
        check("ffprobe", false, "introuvable"),
        check("session-dir", false, "/tmp/sessions"),
        check("cache-dir", false, "/tmp/cache"),
        check("music-dir", false, "non configuré"),
        check("disk-space", false, "0 Go libres"),
        check("capture-backend", false, "indisponible"),
      ]),
      { ...showReady, playerSource: "", playerTitle: "" },
    );
    for (const entry of view.rows) {
      if (entry.tone === "bad") expect(entry.action).not.toBeNull();
    }
    expect(view.tone).toBe("bad");
  });

  test("un rapport sain reste vert même sans action", () => {
    const view = diagnosticView(
      report([
        check("version", true, "2.1.3"),
        check("platform", true, "Linux"),
        check("ffmpeg", true, "/usr/bin/ffmpeg"),
        check("ffprobe", true, "/usr/bin/ffprobe"),
        check("analysis-workers", true, "4"),
      ],
      { tools: { ffmpeg: true, ffprobe: true } }),
      showReady,
    );
    expect(view.tone).toBe("good");
    expect(view.summary).toContain("Tout est en ordre");
    expect(view.rows.every((entry) => entry.action === null)).toBe(true);
  });
});
