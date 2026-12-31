/**
 * Tests du support scanner (Dymano Scan LED) : roue de gobos, mapping des
 * bandes du manuel et écriture dans l'univers du directeur.
 */

import { describe, expect, test } from "bun:test";

import { aimTarget } from "../../src/core/dmx/aim";
import { goboPattern, openingAngleDeg } from "../../src/core/dmx/beam";
import { direct } from "../../src/core/dmx/director";
import { mobileAimTarget } from "../../src/core/dmx/mobileShow";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { defaultPlacement, orientationTowards } from "../../src/core/dmx/placement";
import {
  scannerGoboDmx,
  scannerGoboPattern,
} from "../../src/core/dmx/scanner";
import { instantiateTemplate, TEMPLATES } from "../../src/core/dmx/templates";
import type { Fixture, Patch } from "../../src/core/dmx/types";
import type { FrameState } from "../../src/core/families/types";
import type { Palette } from "../../src/core/show";
import { DEFAULT_SETTINGS } from "../../src/types";

function palette(overrides: Partial<Palette> = {}): Palette {
  return {
    name: "test",
    hue: 20,
    accent: 220,
    spread: 40,
    saturation: 0.8,
    lightness: 0.6,
    ...overrides,
  };
}

function frame(overrides: Partial<FrameState> = {}): FrameState {
  return {
    t: 10,
    width: 100,
    height: 100,
    dpr: 1,
    scene: {
      index: 0,
      start: 0,
      end: 20,
      family: "beams",
      variant: "tunnel",
      backdrop: "waves",
      palette: palette(),
      intensity: 0.8,
      fadeIn: 1,
      fadeOut: 1,
      mood: "pulse",
      role: "refrain",
      reason: "ouverture",
    },
    palette: palette(),
    energy: 0.8,
    bass: 0.8,
    mid: 0.5,
    high: 0.5,
    beat: 0.9,
    beatPhase: 0,
    beatIndex: 4,
    build: 0,
    buildStrength: 0,
    drop: 0,
    beatAge: Infinity,
    dropAge: Infinity,
    surge: 0,
    intensity: 1,
    alpha: 1,
    reduced: false,
    quality: 1,
    seed: 1,
    frame: 0,
    ...overrides,
  };
}

function scannerTemplate() {
  const template = TEMPLATES.find((entry) => entry.id === "dymano-scan-led-9ch");
  if (template === undefined) throw new Error("gabarit Dymano absent");
  return template;
}

function scannerPatch(): Patch {
  const patch = createEmptyPatch();
  const template = scannerTemplate();
  const left = instantiateTemplate(template, 1, "scan-gauche", "Dymano gauche");
  const right = instantiateTemplate(template, 10, "scan-droite", "Dymano droite");
  for (const [fixture, x] of [
    [left, -3],
    [right, 3],
  ] as const) {
    const position = { x, y: patch.room.trussHeight, z: -2 };
    fixture.placement = {
      position,
      mount: "pont",
      orientation: orientationTowards(
        position,
        aimTarget(patch.room),
        template.panRangeDeg ?? 360,
        template.tiltRangeDeg ?? 180,
      ),
      invert: { pan: false, tilt: false },
    };
  }
  patch.fixtures.push(left, right);
  return patch;
}

function universe(values: Record<number, number> = {}): Uint8Array {
  const bytes = new Uint8Array(512);
  for (const [address, value] of Object.entries(values)) {
    bytes[Number(address) - 1] = value;
  }
  return bytes;
}

function scannerFixture(): Fixture {
  return instantiateTemplate(scannerTemplate(), 1, "scan-1", "Dymano");
}

describe("roue de gobos Dymano", () => {
  test("lit les bandes du manuel dans la valeur DMX", () => {
    expect(scannerGoboPattern(0)).toBeNull();
    expect(scannerGoboPattern(7)).toBeNull();
    expect(scannerGoboPattern(8)).toBe(0);
    expect(scannerGoboPattern(15)).toBe(0);
    expect(scannerGoboPattern(16)).toBe(1);
    expect(scannerGoboPattern(60)).toBe(6);
    expect(scannerGoboPattern(64)).toBe(0);
    expect(scannerGoboPattern(119)).toBe(6);
    expect(scannerGoboPattern(120)).toBeNull();
    expect(scannerGoboPattern(127)).toBeNull();
    expect(scannerGoboPattern(128)).toBe(0);
    expect(scannerGoboPattern(255)).toBe(0);
  });

  test("le simulateur applique les bandes Dymano et non le mapping générique", () => {
    const fixture = scannerFixture();

    expect(goboPattern(fixture, universe({ 7: 0 }))).toBeNull();
    expect(goboPattern(fixture, universe({ 7: 12 }))?.index).toBe(0);
    expect(goboPattern(fixture, universe({ 7: 60 }))?.index).toBe(6);
    expect(goboPattern(fixture, universe({ 7: 124 }))).toBeNull();
    expect(goboPattern(fixture, universe({ 7: 150 }))?.index).toBe(0);
  });

  test("ouvre le faisceau à 15 degrés sans canal zoom", () => {
    expect(openingAngleDeg(scannerFixture(), universe())).toBe(15);
  });
});

describe("chorégraphie de gobos", () => {
  test("reste ouverte dans le calme, en mode réduit et sur demande", () => {
    expect(scannerGoboDmx(frame({ energy: 0.1 }))).toBe(0);
    expect(scannerGoboDmx(frame(), { open: true })).toBe(0);
    expect(scannerGoboDmx(frame({ reduced: true }))).toBe(0);
  });

  test("tient un gobo fixe par phrase, décalé entre gauche et droite", () => {
    const calm = frame({ energy: 0.8, build: 0, drop: 0, phraseIndex: 2 });
    const left = scannerGoboDmx(calm, { side: -1 });
    const right = scannerGoboDmx(calm, { side: 1 });

    expect(left).toBeGreaterThanOrEqual(8);
    expect(left).toBeLessThan(64);
    expect((left - 8) % 8).toBe(4);
    expect(scannerGoboDmx(calm, { side: -1 })).toBe(left);
    expect(right).toBeGreaterThanOrEqual(8);
    expect(right).toBeLessThan(64);
    expect(right).not.toBe(left);
  });

  test("fait tourner la roue en montée, sens opposé entre les côtés", () => {
    const low = scannerGoboDmx(frame({ build: 0.4, drop: 0 }), { side: -1 });
    const high = scannerGoboDmx(frame({ build: 0.9, drop: 0 }), { side: -1 });
    const right = scannerGoboDmx(frame({ build: 0.9, drop: 0 }), { side: 1 });

    expect(low).toBeGreaterThanOrEqual(128);
    expect(low).toBeLessThan(192);
    expect(high).toBeGreaterThan(low);
    expect(high).toBeLessThan(192);
    expect(right).toBeGreaterThanOrEqual(192);
  });

  test("secoue le gobo sur un impact", () => {
    const value = scannerGoboDmx(frame({ build: 0, drop: 0.8 }), { side: -1 });

    expect(value).toBeGreaterThanOrEqual(64);
    expect(value).toBeLessThan(120);
    expect((value - 64) % 8).toBeGreaterThan(0);
    expect(scannerGoboDmx(frame({ build: 0, drop: 0.05 }), { side: -1 })).toBeLessThan(64);
  });
});

describe("directeur avec deux scanners", () => {
  test("écrit le gobo, la couleur, le mouvement et laisse macro et reset à zéro", () => {
    const patch = scannerPatch();
    const current = frame({ energy: 0.8, build: 0, drop: 0, phraseIndex: 1 });
    const bytes = direct({
      frame: current,
      settings: DEFAULT_SETTINGS,
      patch,
    });

    // Scanner gauche : adresses 1..9. Gobo CH7 = adresse 7, couleur CH6 = 6.
    expect(bytes[1]).toBeGreaterThan(0);
    expect(bytes[4]).toBe(255);
    expect(bytes[6]).toBe(scannerGoboDmx(current, { side: -1 }));
    expect(bytes[7]).toBe(0);
    expect(bytes[8]).toBe(0);
    const leftStop = patch.fixtures[0]?.colorWheel?.map((stop) => stop.slot) ?? [];
    expect(leftStop).toContain(bytes[5] ?? -1);
    // Scanner droit : adresses 10..18, gobo CH7 = adresse 16.
    expect(bytes[15]).toBe(scannerGoboDmx(current, { side: 1 }));
  });

  test("une teinte chaude ne tombe pas sur le filtre blanc de la roue", () => {
    const patch = scannerPatch();
    const warm = frame({
      palette: palette({ hue: 0 }),
      scene: { ...frame().scene, palette: palette({ hue: 0 }) },
    });
    const bytes = direct({ frame: warm, settings: DEFAULT_SETTINGS, patch });

    expect(bytes[5]).not.toBe(0);
    expect(patch.fixtures[0]?.colorWheel?.some((stop) => stop.slot === bytes[5])).toBe(true);
  });

  test("les deux faisceaux suivent une cible qui change avec la musique", () => {
    const patch = scannerPatch();
    const first = direct({
      frame: frame({ beatIndex: 0, beatPhase: 0 }),
      settings: DEFAULT_SETTINGS,
      patch,
    });
    const second = direct({
      frame: frame({ beatIndex: 5, beatPhase: 0.5, t: 12 }),
      settings: DEFAULT_SETTINGS,
      patch,
    });

    // Pan CH3 = adresse 3, tilt CH4 = adresse 4.
    expect(first[2]).not.toBe(second[2]);
    expect(first[3]).not.toBe(second[3]);
  });

  test("le scanner ne vise que le plan de la zone au sol, même en figure plafond", () => {
    const patch = scannerPatch();
    const fixture = patch.fixtures[0];
    if (fixture === undefined) throw new Error("scanner absent");
    const target = mobileAimTarget({
      patch,
      fixture,
      frame: frame({ build: 0.8, scene: { ...frame().scene, role: "montee" } }),
      figure: "plafond",
      deviceIndex: 0,
      deviceCount: 2,
    });

    expect(target.y).toBeCloseTo(patch.zone.height, 6);
  });

  test("un scanner seul est posé au pont et prend sa course réelle", () => {
    const placement = defaultPlacement(
      "scanner",
      { width: 10, depth: 8, height: 4, trussHeight: 3.5 },
      3.5,
    );

    expect(placement.mount).toBe("pont");
    expect(placement.position.y).toBe(3.5);
  });
});
