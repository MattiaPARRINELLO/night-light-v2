import { describe, expect, test } from "bun:test";

import {
  LYRE_STROBE_CALIBRATION,
  SCANNER_STROBE_CALIBRATION,
  STROBE_CALIBRATION,
  strobeCalibrationFor,
  strobeChannelDmx,
  strobeDmxFrequencyHz,
} from "../../src/core/dmx/strobe";
import { instantiateTemplate, TEMPLATES } from "../../src/core/dmx/templates";
import {
  analyzeLuminanceFrames,
  buildStrobeCurveSnippet,
  strobeTestUniverse,
} from "../../src/dmx/strobe-tool";

describe("courbe strobe distincte par catégorie", () => {
  test("la lyre et le scanner ont leur table, le wash garde la sienne", () => {
    expect(strobeCalibrationFor("lyre")).toBe(LYRE_STROBE_CALIBRATION);
    expect(strobeCalibrationFor("scanner")).toBe(SCANNER_STROBE_CALIBRATION);
    expect(strobeCalibrationFor("wash-mobile")).toBe(STROBE_CALIBRATION);
    expect(strobeCalibrationFor(undefined)).toBe(STROBE_CALIBRATION);
  });

  test("le scanner reste éteint sous DMX 8 et plafonne à 13 Hz", () => {
    expect(strobeDmxFrequencyHz(7, SCANNER_STROBE_CALIBRATION)).toBe(0);
    expect(strobeDmxFrequencyHz(8, SCANNER_STROBE_CALIBRATION)).toBeCloseTo(1, 4);
    expect(strobeDmxFrequencyHz(255, SCANNER_STROBE_CALIBRATION)).toBeCloseTo(13, 4);
    expect(strobeChannelDmx(12, SCANNER_STROBE_CALIBRATION)).toBeLessThanOrEqual(255);
    expect(strobeChannelDmx(20, SCANNER_STROBE_CALIBRATION)).toBe(255);
  });

  test("la lyre reste allumée fixe jusqu'à DMX 9 et démarre à 10", () => {
    for (let dmx = 0; dmx <= 9; dmx += 1) {
      expect(strobeDmxFrequencyHz(dmx, LYRE_STROBE_CALIBRATION)).toBe(0);
    }
    expect(strobeDmxFrequencyHz(10, LYRE_STROBE_CALIBRATION)).toBeCloseTo(0.9654, 4);
    expect(strobeChannelDmx(0.5, LYRE_STROBE_CALIBRATION)).toBe(10);
  });

  test("les fonctions acceptent une table personnalisée", () => {
    const custom = [
      { dmx: 10, hz: 1 },
      { dmx: 110, hz: 11 },
    ];
    expect(strobeChannelDmx(6, custom)).toBe(60);
    expect(strobeDmxFrequencyHz(60, custom)).toBeCloseTo(6, 5);
  });
});

describe("outil de calibrage strobe", () => {
  test("la trame de test allume l'appareil en blanc et ne bouge que le strobe", () => {
    const fixture = instantiateTemplate(
      TEMPLATES.find((entry) => entry.id === "lyre-spot-13ch")!,
      1,
      "lyre",
    );
    const universe = strobeTestUniverse(fixture, 77);
    const channel = (fn: string) =>
      universe[fixture.channels.find((entry) => entry.fn === fn)!.address - 1];
    expect(channel("strobe")).toBe(77);
    expect(channel("dimmer")).toBe(255);
    expect(channel("blanc")).toBe(255);
    expect(channel("pan")).toBe(0);
    expect(channel("tilt")).toBe(0);
  });

  test("génère une table TypeScript triée et valide", () => {
    const snippet = buildStrobeCurveSnippet(
      [
        { dmx: 255, hz: 25.5 },
        { dmx: 8, hz: 0 },
        { dmx: 32, hz: 4 },
      ],
      "LYRE_STROBE_CALIBRATION",
    );
    expect(snippet).toContain("export const LYRE_STROBE_CALIBRATION");
    expect(snippet).toContain("  { dmx: 32, hz: 4 },");
    expect(snippet).toContain("  { dmx: 255, hz: 25.5 },");
    expect(snippet).not.toContain("dmx: 8");
    expect(snippet.indexOf("dmx: 32")).toBeLessThan(snippet.indexOf("dmx: 255"));
  });

  test("compte les flashs frame par frame sur une vidéo ralentie", () => {
    const samples = [];
    for (let index = 0; index < 240; index += 1) {
      const t = index / 60;
      const value = Math.sin(2 * Math.PI * 2 * t) >= 0 ? 200 : 0;
      samples.push({ t, value });
    }
    const result = analyzeLuminanceFrames(samples, 8);
    expect(result.frames).toBe(240);
    expect(result.flashes).toBeGreaterThanOrEqual(7);
    expect(result.videoHz).toBeCloseTo(2, 1);
    expect(result.realHz).toBeCloseTo(16, 0);
  });

  test("ne détecte aucun flash sur une image fixe", () => {
    const samples = [
      { t: 0, value: 100 },
      { t: 0.1, value: 101 },
      { t: 0.2, value: 100 },
    ];
    expect(analyzeLuminanceFrames(samples, 8).realHz).toBe(0);
  });
});
