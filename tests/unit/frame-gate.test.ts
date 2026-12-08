import { describe, expect, it } from "bun:test";
import {
  UNFOCUSED_FRAME_MS,
  renderIntervalMs,
  shouldRenderFrame,
} from "../../src/core/frameGate";

const FRAME_60HZ_MS = 1000 / 60;

describe("décision de rendu selon le focus", () => {
  it("laisse toujours passer la première image", () => {
    expect(shouldRenderFrame(1234, 0, UNFOCUSED_FRAME_MS)).toBe(true);
  });

  it("rend chaque rafraîchissement quand la fenêtre a le focus", () => {
    let lastRenderAt = 0;
    for (let index = 0; index <= 10; index += 1) {
      const timestamp = index * FRAME_60HZ_MS;
      expect(shouldRenderFrame(timestamp, lastRenderAt, renderIntervalMs(true))).toBe(true);
      lastRenderAt = timestamp;
    }
  });

  it("ne rend qu'une image sur deux à 60 Hz sans focus", () => {
    let lastRenderAt = 0;
    let painted = 0;
    for (let index = 0; index <= 60; index += 1) {
      const timestamp = index * FRAME_60HZ_MS;
      if (shouldRenderFrame(timestamp, lastRenderAt, renderIntervalMs(false))) {
        lastRenderAt = timestamp;
        painted += 1;
      }
    }
    // Sur 61 rafraîchissements, une image sur deux environ.
    expect(painted).toBe(31);
  });

  it("ne rattrape pas les images sautées au retour du focus", () => {
    const lastRenderAt = 10 * FRAME_60HZ_MS;
    const returnedAt = lastRenderAt + 1;
    // Le focus revient juste après une image peinte : la suivante repart
    // aussitôt, sans délai accumulé pendant la période bridée.
    expect(shouldRenderFrame(returnedAt, lastRenderAt, renderIntervalMs(true))).toBe(true);
    expect(returnedAt - lastRenderAt).toBeLessThan(UNFOCUSED_FRAME_MS);
  });

  it("garde la cadence de base quand elle est déjà plus lente", () => {
    const ambient = 1000 / 30;
    expect(renderIntervalMs(true, ambient)).toBe(ambient);
    expect(renderIntervalMs(false, ambient)).toBe(ambient);
  });

  it("applique le bridage hors focus à une boucle non bridée", () => {
    expect(renderIntervalMs(false)).toBe(UNFOCUSED_FRAME_MS);
    expect(renderIntervalMs(true)).toBe(0);
  });

  it("ignore un intervalle nul ou invalide", () => {
    const timestamp = 1000;
    expect(shouldRenderFrame(timestamp, timestamp - 1, 0)).toBe(true);
    expect(shouldRenderFrame(timestamp, timestamp - 1, Number.NaN)).toBe(true);
    expect(shouldRenderFrame(timestamp, timestamp - 1, -5)).toBe(true);
  });
});
