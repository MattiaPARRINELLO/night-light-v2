/**
 * Directeur et compilateur au trio (issue #384, piste 4).
 *
 * Ces tests verrouillent la rotation accent / strobe / kick sur les trois
 * rôles du trio, la pondération du centre, la lecture du plan compilé et la
 * stricte identité des setups hors trio (1, 2, 4, 6 mobiles, trio + scanner).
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

/** Trois washes mobiles et quatre washes fixes dont un accent. */
function trioPatch(withFixedAccent = true): Patch {
  const fixtures: Fixture[] = [
    mobile("mobile-g", -4, 1),
    mobile("mobile-c", 0, 9),
    mobile("mobile-d", 4, 17),
    fixedWash("fond-g", -3, 100),
    fixedWash("fond-d", 3, 110),
  ];
  if (withFixedAccent) {
    fixtures.push(
      fixedWash("accent-fixe", 0, 120, "accent", true, true),
    );
  }
  return patchWith(fixtures);
}

function clusterPatch(count: number): Patch {
  const width = 4;
  const xs = Array.from({ length: count }, (_, index) =>
    count === 1 ? 0 : -width + (2 * width * index) / (count - 1),
  );
  return patchWith(
    xs.map((x, index) => mobile(`mobile-${index}`, x, 1 + index * 10)),
  );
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

function channelValue(univers: Uint8Array, fixture: Fixture, fn: "dimmer" | "blanc" | "strobe"): number {
  const slot = fixture.channels.find((channel) => channel.fn === fn);
  return slot === undefined ? 0 : (univers[slot.address - 1] ?? 0);
}

function planAt(patch: Patch, beatIndex: number): CompiledCuePlan {
  return compileIntentions(["frapper", "theme"], {
    patch,
    beatIndex,
    beatPhase: 0,
    seed: 4,
    time: 0,
  });
}

function deviceOf(plan: CompiledCuePlan, id: string): CueDevicePlan {
  const device = plan.devices.find((entry) => entry.fixtureId === id);
  if (device === undefined) throw new Error(`appareil absent du plan : ${id}`);
  return device;
}

describe("trio : rotation accent, strobe et kick sur les trois rôles", () => {
  test("sans wash fixe d'accent, chaque mobile porte chacun des trois rôles", () => {
    const patch = trioPatch(false);
    expect(rigProfile(patch).trio).toBe(true);
    const roles = ["mobile-g", "mobile-c", "mobile-d"];
    const leaders: string[][] = [];
    for (const beatIndex of [0, 4, 8]) {
      const plan = planAt(patch, beatIndex);
      const active = plan.devices
        .filter((device) => device.layers.accent.active)
        .map((device) => device.fixtureId)
        .filter((id) => id.startsWith("mobile-"))
        .sort();
      expect(active).toHaveLength(2);
      const leader = plan.devices
        .filter(
          (device) =>
            device.layers.accent.leader && device.fixtureId.startsWith("mobile-"),
        )
        .map((device) => device.fixtureId);
      expect(leader).toHaveLength(1);
      leaders.push(leader);
      // Le relais est bien celui qui n'est pas actif ce pas-ci.
      const relais = roles.find((id) => !active.includes(id));
      expect(relais).toBeDefined();
    }
    // Le meneur tourne sur les trois rangs, sans privilège du centre.
    expect(leaders.map((entry) => entry[0])).toEqual(["mobile-g", "mobile-c", "mobile-d"]);
  });

  test("avec un wash fixe d'accent, le fixe reste prioritaire et une lyre relaie", () => {
    const patch = trioPatch(true);
    const relays: string[] = [];
    for (const beatIndex of [0, 4, 8]) {
      const plan = planAt(patch, beatIndex);
      const activeAccent = plan.coverage.accent.slice().sort();
      expect(activeAccent).toContain("accent-fixe");
      const mobileActive = activeAccent.filter((id) => id.startsWith("mobile-"));
      expect(mobileActive).toHaveLength(1);
      relays.push(mobileActive[0]!);
      // Le fixe d'accent reste meneur, la lyre relais n'est pas meneuse.
      expect(deviceOf(plan, "accent-fixe").layers.accent.leader).toBe(true);
      expect(deviceOf(plan, mobileActive[0]!).layers.accent.leader).toBe(false);
    }
    expect(relays).toEqual(["mobile-d", "mobile-g", "mobile-c"]);
  });

  test("aucune lyre n'est active en permanence sur un cycle d'accent et de strobe", () => {
    for (const withFixedAccent of [false, true]) {
      const patch = trioPatch(withFixedAccent);
      const activeCount = new Map<string, number>();
      for (const beatIndex of [0, 4, 8]) {
        const plan = planAt(patch, beatIndex);
        for (const id of ["mobile-g", "mobile-c", "mobile-d"]) {
          const active = deviceOf(plan, id).layers.accent.active;
          activeCount.set(id, (activeCount.get(id) ?? 0) + (active ? 1 : 0));
        }
        const strobeIds = plan.coverage.strobe.filter((id) => id.startsWith("mobile-"));
        expect(strobeIds.length).toBeGreaterThan(0);
      }
      for (const count of activeCount.values()) {
        expect(count).toBeGreaterThan(0);
        expect(count).toBeLessThan(3);
      }
    }
  });

  test("au directeur, le kick tourne et se pondère sur les trois rôles", () => {
    const patch = trioPatch(false);
    const mobileFixtures = patch.fixtures.filter((fixture) => fixture.category === "wash-mobile");
    const kickGains = new Map<string, number[]>();
    for (const beatIndex of [0, 4, 8]) {
      const plan = planAt(patch, beatIndex);
      const base = {
        beatIndex,
        beatPhase: 0,
        beat: 0.4,
        bass: 0.4,
        beatAge: 0,
        drop: 0,
        dropAge: Infinity,
        beatGapAverage: 0.5,
        energy: 0.3,
        intensity: 0.4,
      };
      const kickFrame = frame({ ...base, beatGap: 0.25 });
      const calmFrame = frame({ ...base, beatGap: 0.5 });
      const withKick = direct({
        frame: kickFrame,
        settings: settings(),
        patch,
        cuePlan: plan,
      });
      const withoutKick = direct({
        frame: calmFrame,
        settings: settings(),
        patch,
        cuePlan: plan,
      });
      for (const fixture of mobileFixtures) {
        const delta =
          channelValue(withKick, fixture, "dimmer") -
          channelValue(withoutKick, fixture, "dimmer");
        const list = kickGains.get(fixture.id) ?? [];
        list.push(delta);
        kickGains.set(fixture.id, list);
      }
    }
    for (const gains of kickGains.values()) {
      // Chaque lyre reçoit un kick pondéré sur une partie du cycle seulement.
      expect(gains.some((gain) => gain > 0)).toBe(true);
      expect(gains.filter((gain) => gain > 0).length).toBeLessThan(3);
    }
    // À chaque pas, le meneur reçoit un kick plus fort que le répondant, et le
    // relais n'en reçoit pas.
    for (let step = 0; step < 3; step += 1) {
      const gains = [...kickGains.values()].map((list) => list[step]!);
      const sorted = gains.slice().sort((left, right) => right - left);
      expect(sorted[0]).toBeGreaterThan(0);
      expect(sorted[1]).toBeGreaterThan(0);
      expect(sorted[1]).toBeLessThan(sorted[0]!);
      expect(sorted[2]).toBe(0);
    }
  });

  test("le centre reçoit un rôle actif pondéré, jamais exclu ni surmultiplié", () => {
    const patch = trioPatch(false);
    for (const beatIndex of [0, 4, 8]) {
      const plan = planAt(patch, beatIndex);
      const center = deviceOf(plan, "mobile-c");
      if (center.layers.accent.active) {
        expect(center.layers.accent.weight).toBeGreaterThan(0);
        expect(center.layers.accent.weight).toBeLessThanOrEqual(1);
      }
      if (center.layers.strobe.active) {
        expect(center.layers.strobe.weight).toBeGreaterThan(0);
        expect(center.layers.strobe.weight).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe("trio : le directeur lit le plan compilé", () => {
  test("un plan d'accent pilote le côté, le meneur et le blanc du wash d'accent", () => {
    const patch = trioPatch(true);
    const accentFixture = patch.fixtures.find((fixture) => fixture.id === "accent-fixe")!;
    const beatIndex = 0;
    const plan = planAt(patch, beatIndex);
    const impact = frame({
      beatIndex,
      beatPhase: 0,
      beat: 0.9,
      drop: 0,
      dropAge: Infinity,
      energy: 0.9,
      beatAge: 0.02,
      rest: 1,
    });
    const render = (cuePlan: CompiledCuePlan): Uint8Array =>
      direct({ frame: impact, settings: settings({ flashes: 1.5 }), patch, cuePlan });
    const basePlan = structuredClone(plan);
    const accentLayer = deviceOf(basePlan, "accent-fixe").layers.accent;
    accentLayer.active = true;
    accentLayer.white = true;
    accentLayer.leader = true;
    accentLayer.level = 1;
    accentLayer.weight = 1;
    accentLayer.side = -1;

    const reference = render(basePlan);
    expect(channelValue(reference, accentFixture, "dimmer")).toBeGreaterThan(0);

    const inactive = structuredClone(basePlan);
    deviceOf(inactive, "accent-fixe").layers.accent.active = false;
    deviceOf(inactive, "accent-fixe").layers.accent.level = 0;
    expect(channelValue(render(inactive), accentFixture, "dimmer")).toBe(0);

    const noWhite = structuredClone(basePlan);
    deviceOf(noWhite, "accent-fixe").layers.accent.white = false;
    expect(channelValue(render(noWhite), accentFixture, "dimmer")).toBeLessThan(
      channelValue(reference, accentFixture, "dimmer"),
    );

    const responder = structuredClone(basePlan);
    deviceOf(responder, "accent-fixe").layers.accent.leader = false;
    expect(channelValue(render(responder), accentFixture, "dimmer")).toBeLessThan(
      channelValue(reference, accentFixture, "dimmer"),
    );
  });

  test("au trio, le côté du plan d'accent décide le flash sur un temps ordinaire", () => {
    const patch = trioPatch(true);
    const accentFixture = patch.fixtures.find((fixture) => fixture.id === "accent-fixe")!;
    const beatIndex = 0;
    const basePlan = planAt(patch, beatIndex);
    const ordinary = frame({
      beatIndex,
      beatPhase: 0,
      beat: 0.9,
      beatAge: 0.02,
      drop: 0,
      dropAge: Infinity,
      rest: 1,
    });
    const renderWithSide = (side: -1 | 0 | 1): number => {
      const plan = structuredClone(basePlan);
      for (const device of plan.devices) {
        device.layers.strobe.active = false;
        device.layers.strobe.intensity = 0;
        device.layers.strobe.weight = 0;
      }
      const layer = deviceOf(plan, "accent-fixe").layers.accent;
      layer.active = true;
      layer.white = true;
      layer.leader = true;
      layer.level = 1;
      layer.weight = 1;
      layer.side = side;
      return channelValue(
        direct({ frame: ordinary, settings: settings({ flashes: 1.5 }), patch, cuePlan: plan }),
        accentFixture,
        "dimmer",
      );
    };
    const onSide = renderWithSide(-1);
    const offSide = renderWithSide(1);
    const center = renderWithSide(0);
    expect(onSide).toBeGreaterThan(offSide);
    expect(center).toBeGreaterThan(0);
    expect(center).toBeGreaterThan(offSide);
  });

  test("le blanc d'impact du plan d'accent entre dans le whiteMix des washes du trio", () => {
    const patch = trioPatch(false);
    const mobileFixture = patch.fixtures.find((fixture) => fixture.id === "mobile-g")!;
    const beatIndex = 0;
    const plan = planAt(patch, beatIndex);
    const mobilePlan = deviceOf(plan, "mobile-g");
    mobilePlan.layers.accent.active = true;
    mobilePlan.layers.accent.white = true;
    mobilePlan.layers.accent.level = 1;
    mobilePlan.layers.accent.weight = 1;
    mobilePlan.layers.accent.leader = true;
    for (const device of plan.devices) {
      device.layers.strobe.active = false;
      device.layers.strobe.intensity = 0;
      device.layers.strobe.weight = 0;
    }
    const impact = frame({
      beatIndex,
      beatPhase: 0,
      drop: 1,
      dropAge: 0.05,
      beat: 0.2,
      beatAge: 0.5,
      energy: 0.8,
    });
    const withWhite = direct({
      frame: impact,
      settings: settings({ flashes: 1.5 }),
      patch,
      cuePlan: plan,
    });
    const noWhitePlan = structuredClone(plan);
    deviceOf(noWhitePlan, "mobile-g").layers.accent.white = false;
    const withoutWhite = direct({
      frame: impact,
      settings: settings({ flashes: 1.5 }),
      patch,
      cuePlan: noWhitePlan,
    });
    expect(channelValue(withWhite, mobileFixture, "blanc")).toBeGreaterThan(
      channelValue(withoutWhite, mobileFixture, "blanc"),
    );
  });

  test("le strobe suit planStrobe côté et poids par appareil", () => {
    const patch = trioPatch(true);
    const beatIndex = 0;
    const plan = planAt(patch, beatIndex);
    const dropFrame = frame({
      t: 10,
      beatIndex,
      beatPhase: 0,
      beat: 1,
      drop: 1,
      dropAge: 0,
      energy: 0.9,
      beatAge: 0.02,
      scene: {
        ...frame().scene,
        role: "drop",
        reason: "drop",
        mood: "explosif",
      },
    });
    const render = (cuePlan: CompiledCuePlan): Uint8Array =>
      direct({ frame: dropFrame, settings: settings({ flashes: 1.5 }), patch, cuePlan });
    const base = render(plan);
    const active = plan.devices.filter((device) => device.layers.strobe.active);
    expect(active.length).toBeGreaterThan(0);
    for (const device of active) {
      const fixture = patch.fixtures.find((entry) => entry.id === device.fixtureId)!;
      expect(channelValue(base, fixture, "strobe")).toBeGreaterThan(0);
    }
    const offPlan = structuredClone(plan);
    for (const device of offPlan.devices) {
      device.layers.strobe.active = false;
      device.layers.strobe.intensity = 0;
      device.layers.strobe.weight = 0;
    }
    const off = render(offPlan);
    for (const fixture of patch.fixtures) {
      expect(channelValue(off, fixture, "strobe")).toBe(0);
    }
  });

  test("le côté planStrobe l'emporte sur le côté global du strobe au trio", () => {
    const patch = trioPatch(false);
    const beatIndex = 0;
    const basePlan = planAt(patch, beatIndex);
    // Force un strobe latéral gauche actif sur la frame.
    const dropFrame = frame({
      beatIndex,
      beatPhase: 0,
      beat: 1,
      drop: 1,
      dropAge: 0,
      energy: 0.9,
      beatAge: 0.02,
      scene: {
        ...frame().scene,
        role: "drop",
        reason: "drop",
        mood: "explosif",
      },
    });
    const centerFixture = patch.fixtures.find((fixture) => fixture.id === "mobile-c")!;
    const sidePlan = (side: -1 | 1): CompiledCuePlan => {
      const plan = structuredClone(basePlan);
      for (const device of plan.devices) {
        if (!device.fixtureId.startsWith("mobile-")) continue;
        device.layers.strobe.active = device.fixtureId !== "mobile-d";
        device.layers.strobe.intensity = 1;
        device.layers.strobe.weight = 1;
        device.layers.strobe.leader = true;
      }
      deviceOf(plan, "mobile-c").layers.strobe.side = side;
      deviceOf(plan, "mobile-g").layers.strobe.side = -1;
      return plan;
    };
    const leftCenter = direct({
      frame: dropFrame,
      settings: settings({ flashes: 1.5 }),
      patch,
      cuePlan: sidePlan(-1),
    });
    const rightCenter = direct({
      frame: dropFrame,
      settings: settings({ flashes: 1.5 }),
      patch,
      cuePlan: sidePlan(1),
    });
    // Le centre suit le côté indiqué par le plan, pas un côté global figé.
    expect(
      channelValue(leftCenter, centerFixture, "strobe") !==
        channelValue(rightCenter, centerFixture, "strobe") ||
        channelValue(leftCenter, centerFixture, "dimmer") !==
          channelValue(rightCenter, centerFixture, "dimmer"),
    ).toBe(true);
  });
});

describe("trio : wash d'accent éteint hors impact, wash de fond jamais éteint", () => {
  test("hors impact l'accent fixe est noir et le fond reste allumé", () => {
    const patch = trioPatch(true);
    const plan = planAt(patch, 0);
    const quiet = frame({
      beatIndex: 0,
      beatPhase: 0,
      beat: 0,
      bass: 0,
      energy: 0.2,
      drop: 0,
      dropAge: Infinity,
      beatAge: Infinity,
      hat: 0,
      hatAge: Infinity,
      snare: 0,
      snareAge: Infinity,
      build: 0,
      rest: 1,
      scene: {
        ...frame().scene,
        mood: "calme",
        role: "couplet",
        reason: "section",
      },
    });
    const quietUniverse = direct({
      frame: quiet,
      settings: settings({ flashes: 0.6 }),
      patch,
      cuePlan: plan,
    });
    const accentFixture = patch.fixtures.find((fixture) => fixture.id === "accent-fixe")!;
    expect(channelValue(quietUniverse, accentFixture, "dimmer")).toBe(0);
    for (const id of ["fond-g", "fond-d"]) {
      const fixture = patch.fixtures.find((entry) => entry.id === id)!;
      expect(channelValue(quietUniverse, fixture, "dimmer")).toBeGreaterThan(0);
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
    const plan = planAt(patch, 0);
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

  test("1, 2, 4 et 6 mobiles gardent une sortie de référence inchangée", () => {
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
        {
          ...mobile("scan", 4, 60),
          category: "scanner",
        },
      ],
    };
    expect(rigProfile(patch).trio).toBeUndefined();
    expect(referenceUniverse(patch)).toBe("ea403318");
  });
});
