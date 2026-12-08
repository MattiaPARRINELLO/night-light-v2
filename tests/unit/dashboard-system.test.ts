import { describe, expect, it } from "bun:test";
import { CAPTURE_STALE_MS, SILENCE_RMS, systemReport, type SystemInput } from "../../src/dashboard/systemStatus";

function input(patch: Partial<SystemInput> = {}): SystemInput {
  return {
    now: 1_000_000,
    linkAlive: true,
    playerSource: "MPRIS",
    playerTitle: "Get Lucky",
    captureOpen: true,
    captureRate: 20,
    captureLastAt: 999_900,
    rms: 0.2,
    showFps: 60,
    ...patch,
  };
}

describe("état du système en langage clair", () => {
  it("annonce un lecteur, du son et un projecteur quand tout va bien", () => {
    const report = systemReport(input());
    expect(report.player.value).toBe("Lecteur détecté");
    expect(report.player.note).toContain("Get Lucky");
    expect(report.capture.value).toBe("Le son du PC arrive");
    expect(report.projector.value).toBe("Projecteur connecté");
    expect(report.overall).toEqual({ label: "Tout est prêt", tone: "good" });
  });

  it("demande d'ouvrir un lecteur quand aucun n'est détecté", () => {
    const report = systemReport(input({ playerSource: "", playerTitle: "" }));
    expect(report.player.value).toBe("Aucun lecteur détecté");
    expect(report.player.tone).toBe("warn");
    expect(report.overall.label).toBe("À vérifier");
  });

  it("distingue un lecteur prêt sans morceau d'un lecteur qui joue", () => {
    const report = systemReport(input({ playerTitle: "" }));
    expect(report.player.value).toBe("Lecteur prêt");
    expect(report.player.note).toContain("MPRIS");
    expect(report.player.note).toContain("aucun morceau");
  });

  it("décrit une capture fermée, silencieuse ou figée", () => {
    expect(systemReport(input({ captureOpen: false })).capture.value).toBe("Fermée");
    expect(systemReport(input({ rms: SILENCE_RMS / 2 })).capture.value).toBe("Ouverte, silence");
    const stale = systemReport(input({ captureLastAt: 1_000_000 - CAPTURE_STALE_MS - 3000 }));
    expect(stale.capture.value).toBe("Ouverte, sans signal");
    expect(stale.capture.note).toContain("5 s");
  });

  it("signale un projecteur saccadé ou encore sans image", () => {
    expect(systemReport(input({ showFps: 18 })).projector.value).toBe("Saccadé");
    expect(systemReport(input({ showFps: 18 })).projector.tone).toBe("bad");
    expect(systemReport(input({ showFps: 0 })).projector.value).toBe("En attente d'images");
  });

  it("priorise l'écran de show injoignable quand la liaison est perdue", () => {
    const report = systemReport(input({ linkAlive: false }));
    expect(report.player.value).toBe("Inconnu");
    expect(report.capture.value).toBe("Inconnue");
    expect(report.projector.value).toBe("Aucun écran connecté");
    expect(report.overall).toEqual({ label: "Écran de show injoignable", tone: "off" });
  });
});
