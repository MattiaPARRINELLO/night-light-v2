/**
 * Blanc d'impact coordonné au trio (issue #384, piste 5).
 *
 * Trois washes mobiles et des washes fixes : le wash d'accent fixe reste
 * prioritaire, une seule lyre relais reçoit le blanc à un niveau distinct, les
 * autres lyres restent sur leur teinte, le fond n'est pas éteint et le budget
 * `safety.white = false` coupe toute la couche blanche. Les setups hors trio
 * gardent leurs références figées.
 */

import { describe, expect, test } from "bun:test";

import {
  compileIntentions,
  type CompiledCuePlan,
  type CueDevicePlan,
} from "../../src/core/dmx/compiler";
import { direct } from "../../src/core/dmx/director";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { rigProfile } from "../../src/core/dmx/rig";
import type { Fixture, Patch } from "../../src/core/dmx/types";
import type { FrameState } from "../../src/core/families/types";
import type { Palette } from "../../src/core/show";
import { DEFAULT_SETTINGS, type RenderSettings } from "../../src/types";

function palette(overrides: Partial<Palette> = {}): Palette {
  return {
    name: "test",
    hue: 200,
    accent: 20,
    spread: 40,
    saturation: 0.8,
    lightness: 0.6,
    ...overrides,
  };
}

function mobile(id: string, x: number, base: number): Fixture {
  return {
    id,
    name: id,
    category: "wash-mobile",
    channels: [
      { address: base, fn: "pan" },
      { address: base + 1, fn: "tilt" },
      { address: base + 2, fn: "dimmer" },
      { address: base + 3, fn: "rouge" },
      { address: base + 4, fn: "vert" },
      { address: base + 5, fn: "bleu" },
      { address: base + 6, fn: "blanc" },
      { address: base + 7, fn: "strobe" },
    ],
    placement: {
      position: { x, y: 3, z: -2 },
      mount: "pont",
      orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 360, tiltRangeDeg: 180 },
      invert: { pan: false, tilt: false },
    },
  };
}

function fixedWash(
  id: string,
  x: number,
  base: number,
  role?: Fixture["role"],
  withWhite = false,
  withStrobe = false,
): Fixture {
  const channels: Fixture["channels"] = [
    { address: base, fn: "dimmer" },
    { address: base + 1, fn: "rouge" },
    { address: base + 2, fn: "vert" },
    { address: base + 3, fn: "bleu" },
  ];
  let next = base + 4;
  if (withWhite) {
    channels.push({ address: next, fn: "blanc" });
    next += 1;
  }
  if (withStrobe) {
    channels.push({ address: next, fn: "strobe" });
  }
  const fixture: Fixture = {
    id,
    name: id,
    category: "wash-fixe",
    channels,
    placement: {
      position: { x, y: 0, z: 2 },
      mount: "sol",
      orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 360, tiltRangeDeg: 180 },
      invert: { pan: false, tilt: false },
    },
  };
  return role === undefined ? fixture : { ...fixture, role };
}

function patchWith(fixtures: Fixture[]): Patch {
  return { ...createEmptyPatch(), fixtures, screenEnabled: false };
}

function trioPatch(withFixedAccent = true): Patch {
  const fixtures: Fixture[] = [
    mobile("mobile-g", -4, 1),
    mobile("mobile-c", 0, 9),
    mobile("mobile-d", 4, 17),
    fixedWash("fond-g", -3, 100),
    fixedWash("fond-d", 3, 110),
  ];
  if (withFixedAccent) {
    fixtures.push(fixedWash("accent-fixe", 0, 120, "accent", true, true));
  }
  return patchWith(fixtures);
}

function clusterPatch(count: number): Patch {
  const width = 4;
  const xs = Array.from({ length: count }, (_, index) =>
    count === 1 ? 0 : -width + (2 * width * index) / (count - 1),
  );
  return patchWith(xs.map((x, index) => mobile(`mobile-${index}`, x, 1 + index * 10)));
}

function frame(overrides: Partial<FrameState> = {}): FrameState {
  return {
    t: 10,
    width: 128,
    height: 72,
    dpr: 1,
    scene: {
      index: 0,
      start: 0,
      end: 40,
      family: "beams",
      variant: "tunnel",
      backdrop: "waves",
      palette: palette(),
      intensity: 0.8,
      fadeIn: 1,
      fadeOut: 1,
      mood: "pulse",
      role: "couplet",
      reason: "section",
    },
    palette: palette(),
    energy: 0.7,
    bass: 0.6,
    mid: 0.5,
    high: 0.3,
    beat: 0.9,
    beatPhase: 0,
    beatIndex: 0,
    beatGap: 0.5,
    beatGapAverage: 0.5,
    meterBeats: 4,
    barIndex: 0,
    beatInBar: 0,
    phraseIndex: 0,
    beatInPhrase: 0,
    phraseBeats: 16,
    hat: 0,
    hatAge: Infinity,
    snare: 0,
    snareAge: Infinity,
    build: 0,
    buildStrength: 0,
    drop: 0,
    beatAge: 0.02,
    dropAge: Infinity,
    surge: 0,
    intensity: 1,
    alpha: 1,
    reduced: false,
    quality: 1,
    seed: 3,
    frame: 0,
    ...overrides,
  } as unknown as FrameState;
}

function settings(overrides: Partial<RenderSettings> = {}): RenderSettings {
  return { ...DEFAULT_SETTINGS, ...overrides };
}

function channelValue(
  univers: Uint8Array,
  fixture: Fixture,
  fn: "dimmer" | "blanc" | "strobe" | "rouge" | "vert" | "bleu",
): number {
  const slot = fixture.channels.find((channel) => channel.fn === fn);
  return slot === undefined ? 0 : (univers[slot.address - 1] ?? 0);
}

function fixtureOf(patch: Patch, id: string): Fixture {
  const fixture = patch.fixtures.find((entry) => entry.id === id);
  if (fixture === undefined) throw new Error(`appareil absent : ${id}`);
  return fixture;
}

function deviceOf(plan: CompiledCuePlan, id: string): CueDevicePlan {
  const device = plan.devices.find((entry) => entry.fixtureId === id);
  if (device === undefined) throw new Error(`appareil absent du plan : ${id}`);
  return device;
}

const FULL_SAFETY = { flash: 1, strobe: 1, white: true, motion: true };

function whitePlan(patch: Patch, beatIndex: number, white = true): CompiledCuePlan {
  return compileIntentions(["blanc", "theme"], {
    patch,
    beatIndex,
    beatPhase: 0,
    seed: 4,
    time: 0,
    energy: 0.9,
    safety: { ...FULL_SAFETY, white },
  });
}

function impactFrame(beatIndex = 0): FrameState {
  return frame({
    t: 10,
    beatIndex,
    beatPhase: 0,
    beat: 0.9,
    beatAge: 0.02,
    drop: 1,
    dropAge: 0.02,
    energy: 0.9,
  });
}

describe("trio : table d'impact blanche coordonnée", () => {
  test("le wash d'accent fixe reste premier, une seule lyre relaie en niveau distinct", () => {
    const patch = trioPatch(true);
    for (const beatIndex of [0, 4, 8]) {
      const plan = whitePlan(patch, beatIndex);
      const accent = deviceOf(plan, "accent-fixe");
      expect(accent.layers.accent.active).toBe(true);
      expect(accent.layers.accent.white).toBe(true);
      const mobileAccents = plan.coverage.accent.filter((id) => id.startsWith("mobile-"));
      expect(mobileAccents).toHaveLength(1);
      const relay = deviceOf(plan, mobileAccents[0]!);
      expect(relay.layers.accent.active).toBe(true);
      expect(relay.layers.accent.white).toBe(true);
      expect(relay.layers.accent.leader).toBe(false);
      expect(accent.layers.accent.weight).toBeGreaterThan(relay.layers.accent.weight);
      expect(relay.layers.accent.weight).toBeGreaterThan(0);
      for (const id of ["mobile-g", "mobile-c", "mobile-d"]) {
        if (id === mobileAccents[0]) continue;
        const device = deviceOf(plan, id);
        expect(device.layers.accent.active).toBe(false);
        expect(device.layers.accent.white).toBe(false);
      }
    }
    // Le relais tourne bien sur les trois rangs, centre compris au troisième pas.
    expect(whitePlan(patch, 8).coverage.accent).toContain("mobile-c");
  });

  test("sans wash fixe d'accent, seules deux lyres blanchissent, à des niveaux distincts", () => {
    const patch = trioPatch(false);
    const plan = whitePlan(patch, 0);
    const whiteIds = plan.devices
      .filter((device) => device.layers.accent.white)
      .map((device) => device.fixtureId)
      .sort();
    expect(whiteIds).toEqual(["mobile-c", "mobile-g"]);
    expect(plan.coverage.accent.slice().sort()).toEqual(["mobile-c", "mobile-g"]);
    const leader = deviceOf(plan, "mobile-g");
    const responder = deviceOf(plan, "mobile-c");
    expect(leader.layers.accent.leader).toBe(true);
    expect(responder.layers.accent.leader).toBe(false);
    expect(leader.layers.accent.weight).toBeGreaterThan(responder.layers.accent.weight);
    expect(responder.layers.accent.weight).toBeGreaterThan(0);
    expect(deviceOf(plan, "mobile-d").layers.accent.white).toBe(false);
  });

  test("le wash au trio ne choisit jamais le blanc permanent, surtout au centre", () => {
    const patch = trioPatch(true);
    const plan = whitePlan(patch, 8);
    for (const device of plan.devices) {
      expect(device.layers.wash.color).not.toBe("white");
    }
    expect(deviceOf(plan, "mobile-c").layers.wash.color).not.toBe("white");
  });

  test("au directeur, seuls l'accent fixe et le relais reçoivent du blanc, le fond reste allumé", () => {
    const patch = trioPatch(true);
    const plan = whitePlan(patch, 0);
    const univers = direct({
      frame: impactFrame(0),
      settings: settings({ flashes: 1.5 }),
      patch,
      cuePlan: plan,
    });
    const accentFixture = fixtureOf(patch, "accent-fixe");
    const relayFixture = fixtureOf(patch, "mobile-d");
    const accentWhite = channelValue(univers, accentFixture, "blanc");
    const relayWhite = channelValue(univers, relayFixture, "blanc");
    expect(accentWhite).toBeGreaterThan(0);
    expect(relayWhite).toBeGreaterThan(0);
    expect(accentWhite).toBeGreaterThan(relayWhite);
    expect(relayWhite).toBeLessThan(255);
    // Les deux autres lyres ne blanchissent pas.
    for (const id of ["mobile-g", "mobile-c"]) {
      expect(channelValue(univers, fixtureOf(patch, id), "blanc")).toBe(0);
    }
    // Les washes de fond ne sont pas éteints par l'impact.
    for (const id of ["fond-g", "fond-d"]) {
      expect(channelValue(univers, fixtureOf(patch, id), "dimmer")).toBeGreaterThan(0);
    }
  });

  test("après la fenêtre d'impact, le relais rend sa teinte", () => {
    const patch = trioPatch(true);
    const plan = whitePlan(patch, 0);
    const after = frame({
      t: 10,
      beatIndex: 0,
      beatPhase: 0,
      beat: 0,
      beatAge: Infinity,
      drop: 0,
      dropAge: 5,
      energy: 0.9,
    });
    const univers = direct({
      frame: after,
      settings: settings({ flashes: 1.5 }),
      patch,
      cuePlan: plan,
    });
    const baseline = structuredClone(plan);
    for (const device of baseline.devices) {
      device.layers.accent.white = false;
    }
    const reference = direct({
      frame: after,
      settings: settings({ flashes: 1.5 }),
      patch,
      cuePlan: baseline,
    });
    const relayFixture = fixtureOf(patch, "mobile-d");
    expect(Math.abs(
      channelValue(univers, relayFixture, "blanc") -
        channelValue(reference, relayFixture, "blanc"),
    )).toBeLessThanOrEqual(1);
    expect(channelValue(univers, relayFixture, "dimmer")).toBeGreaterThan(0);
    expect(channelValue(univers, fixtureOf(patch, "accent-fixe"), "blanc")).toBe(0);
    for (const id of ["mobile-g", "mobile-c"]) {
      expect(channelValue(univers, fixtureOf(patch, id), "blanc")).toBe(
        channelValue(reference, fixtureOf(patch, id), "blanc"),
      );
    }
  });

  test("safety.white = false coupe toute la couche blanche du trio", () => {
    const patch = trioPatch(true);
    const plan = whitePlan(patch, 0, false);
    expect(plan.safety.white).toBe(false);
    for (const device of plan.devices) {
      expect(device.layers.accent.white).toBe(false);
      expect(device.layers.wash.color).not.toBe("white");
    }
    const univers = direct({
      frame: impactFrame(0),
      settings: settings({ flashes: 1.5 }),
      patch,
      cuePlan: plan,
    });
    for (const fixture of patch.fixtures) {
      const slot = fixture.channels.find((channel) => channel.fn === "blanc");
      const light =
        channelValue(univers, fixture, "rouge") +
        channelValue(univers, fixture, "vert") +
        channelValue(univers, fixture, "bleu") +
        channelValue(univers, fixture, "dimmer");
      const white = slot === undefined ? 0 : (univers[slot.address - 1] ?? 0);
      // Aucun canal W ne porte de flash blanc : seul le blanc naturel résiduel
      // de la teinte RGBW peut subsister, très loin d'un blanc plein.
      expect(white / Math.max(1, white + light)).toBeLessThan(0.25);
    }
    expect(channelValue(univers, fixtureOf(patch, "accent-fixe"), "dimmer")).toBe(0);
    for (const id of ["fond-g", "fond-d"]) {
      expect(channelValue(univers, fixtureOf(patch, id), "dimmer")).toBeGreaterThan(0);
    }
  });
});

describe("hors trio : références figées", () => {
  function digest(bytes: Uint8Array): string {
    let hash = 2166136261;
    for (const byte of bytes) {
      hash ^= byte;
      hash = Math.imul(hash, 16777619) >>> 0;
    }
    return hash.toString(16).padStart(8, "0");
  }

  function referenceUniverse(patch: Patch): string {
    const plan = compileIntentions(["frapper", "theme"], {
      patch,
      beatIndex: 0,
      beatPhase: 0,
      seed: 4,
      time: 0,
    });
    const universe = direct({
      frame: frame({
        beatIndex: 0,
        beatPhase: 0.25,
        drop: 0.6,
        dropAge: 0.1,
        beat: 0.8,
        beatAge: 0.03,
        energy: 0.85,
      }),
      settings: settings({ flashes: 1.2 }),
      patch,
      cuePlan: plan,
    });
    return digest(universe);
  }

  test("1, 2, 4 et 6 mobiles gardent leur sortie de référence", () => {
    const references: Record<number, string> = {
      1: "7bf3c286",
      2: "293d5a68",
      4: "6fe30e80",
      6: "3754f8a7",
    };
    for (const count of [1, 2, 4, 6] as const) {
      expect(referenceUniverse(clusterPatch(count))).toBe(references[count]!);
    }
  });

  test("trois washes et un scanner restent hors trio et figés", () => {
    const base = clusterPatch(3);
    const patch: Patch = {
      ...base,
      fixtures: [
        ...base.fixtures,
        { ...mobile("scan", 4, 60), category: "scanner" },
      ],
    };
    expect(rigProfile(patch).trio).toBeUndefined();
    expect(referenceUniverse(patch)).toBe("ea403318");
  });
});
