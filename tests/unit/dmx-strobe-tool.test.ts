import { describe, expect, test } from "bun:test";

import {
  LYRE_STROBE_CALIBRATION,
  STROBE_CALIBRATION,
  strobeCalibrationFor,
  strobeChannelDmx,
  strobeDmxFrequencyHz,
} from "../../src/core/dmx/strobe";
import { instantiateTemplate, TEMPLATES } from "../../src/core/dmx/templates";
import {
  buildStrobeCurveSnippet,
  slowedVideoHz,
  strobeTestUniverse,
} from "../../src/dmx/strobe-tool";

describe("courbe strobe distincte pour la lyre", () => {
  test("la lyre utilise sa propre table, le wash garde la sienne", () => {
    expect(strobeCalibrationFor("lyre")).toBe(LYRE_STROBE_CALIBRATION);
    expect(strobeCalibrationFor("wash-mobile")).toBe(STROBE_CALIBRATION);
    expect(strobeCalibrationFor(undefined)).toBe(STROBE_CALIBRATION);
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

  test("calcule la fréquence depuis une vidéo ralentie", () => {
    expect(slowedVideoHz(10, 2, 8)).toBeCloseTo(40, 5);
    expect(slowedVideoHz(0, 2, 8)).toBe(0);
    expect(slowedVideoHz(10, 0, 8)).toBe(0);
  });
});
