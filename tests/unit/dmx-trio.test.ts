/**
 * Tests du profil trio (issue #384).
 *
 * La nouvelle grammaire à trois rangs ne s'active que pour exactement trois
 * washes mobiles, avec ou sans washes fixes. Tout autre patch (1, 2, 4, 6
 * mobiles, trois lyres, appareils fixes seuls) garde strictement le chemin
 * historique : mêmes équipes, mêmes phases, mêmes plans compilés.
 */

import { describe, expect, test } from "bun:test";

import { compileIntentions } from "../../src/core/dmx/compiler";
import { mobileAimTarget } from "../../src/core/dmx/mobileShow";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import {
  SPATIAL_PRIMITIVES,
  spatialDirectives,
} from "../../src/core/dmx/primitives";
import { lateralRankFor, rigProfile } from "../../src/core/dmx/rig";
import { TUNING } from "../../src/core/dmx/tuning";
import { spatialRoom } from "../../src/core/dmx/spatial";
import type { Fixture, FixtureCategory, Patch } from "../../src/core/dmx/types";
import type { FrameState } from "../../src/core/families/types";

const WIDTHS: Record<number, number[]> = {
  1: [0],
  2: [-3, 3],
  3: [-3, 0, 3],
  4: [-4, -1.3, 1.3, 4],
  6: [-4.2, -2.5, -0.8, 0.8, 2.5, 4.2],
};

function mobile(
  id: string,
  category: FixtureCategory,
  x: number,
  base = 1,
): Fixture {
  return {
    id,
    name: id,
    category,
    channels: [
      { address: base, fn: "pan" },
      { address: base + 1, fn: "tilt" },
      { address: base + 2, fn: "dimmer" },
      { address: base + 3, fn: "rouge" },
      { address: base + 4, fn: "vert" },
      { address: base + 5, fn: "bleu" },
    ],
    placement: {
      position: { x, y: 3, z: -2 },
      mount: "pont",
      orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 360, tiltRangeDeg: 180 },
      invert: { pan: false, tilt: false },
    },
  };
}

function fixedWash(id: string, x: number, base = 100): Fixture {
  return {
    id,
    name: id,
    category: "wash-fixe",
    channels: [
      { address: base, fn: "rouge" },
      { address: base + 1, fn: "vert" },
      { address: base + 2, fn: "bleu" },
      { address: base + 3, fn: "dimmer" },
    ],
    placement: {
      position: { x, y: 0, z: 2 },
      mount: "sol",
      orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 360, tiltRangeDeg: 180 },
      invert: { pan: false, tilt: false },
    },
  };
}

function scanner(id: string, x: number, base = 200): Fixture {
  return { ...mobile(id, "scanner", x, base) };
}

function withRole(fixture: Fixture, role: Fixture["role"]): Fixture {
  return { ...fixture, role };
}

function trioParams(patch: Patch) {
  const rig = rigProfile(patch);
  return { trio: rig.trio === true, lateralRanks: rig.lateralRanks };
}

function patchWith(fixtures: Fixture[]): Patch {
  return { ...createEmptyPatch(), fixtures, screenEnabled: false };
}

function patchOf(
  count: 1 | 2 | 3 | 4 | 6,
  category: FixtureCategory,
  idPrefix: string = category,
): Patch {
  return patchWith(
    WIDTHS[count]!.map((x, index) =>
      mobile(`${idPrefix}-${index}`, category, x, 1 + index * 8),
    ),
  );
}

function frameAt(beatIndex: number, beatPhase = 0): FrameState {
  return {
    t: (beatIndex + beatPhase) * 0.5,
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
      palette: ["#ff0000", "#00ff00"],
      intensity: 0.8,
      fadeIn: 1,
      fadeOut: 1,
      mood: "pulse",
      role: "couplet",
      reason: "section",
    },
    palette: ["#ff0000", "#00ff00"],
    energy: 0.7,
    bass: 0.6,
    mid: 0.5,
    high: 0.5,
    beat: 0.8,
    beatPhase,
    beatIndex,
    beatGap: 0.5,
    beatGapAverage: 0.5,
    meterBeats: 4,
    barIndex: Math.floor(beatIndex / 4),
    beatInBar: beatIndex % 4,
    phraseIndex: 0,
    beatInPhrase: beatIndex % 16,
    phraseBeats: 16,
    hat: 0,
    hatAge: Infinity,
    snare: 0,
    snareAge: Infinity,
    build: 0,
    buildStrength: 0,
    drop: 0,
    beatAge: 0.05,
    dropAge: Infinity,
    surge: 0,
    intensity: 1,
    alpha: 1,
    reduced: false,
    quality: 1,
    seed: 3,
    frame: 0,
  } as unknown as FrameState;
}

describe("rigProfile : profil trio réservé à trois washes mobiles", () => {
  test("trois washes mobiles exposent trois rangs normalisés", () => {
    const rig = rigProfile(patchOf(3, "wash-mobile"));
    expect(rig.mode).toBe("troupe");
    expect(rig.trio).toBe(true);
    expect(rig.lateralRanks).toEqual({
      "wash-mobile-0": -1,
      "wash-mobile-1": 0,
      "wash-mobile-2": 1,
    });
  });

  test("trois washes mobiles avec washes fixes gardent le profil trio", () => {
    const patch = patchWith([
      ...patchOf(3, "wash-mobile").fixtures,
      fixedWash("par-g", -4, 100),
      fixedWash("par-d", 4, 110),
    ]);
    const rig = rigProfile(patch);
    expect(rig.mobileCount).toBe(3);
    expect(rig.trio).toBe(true);
    expect(rig.lateralRanks).toEqual({
      "wash-mobile-0": -1,
      "wash-mobile-1": 0,
      "wash-mobile-2": 1,
    });
  });

  test("trois lyres et les autres effectifs n'exposent pas le profil trio", () => {
    for (const category of ["lyre", "scanner"] as const) {
      const rig = rigProfile(patchOf(3, category));
      expect(rig.trio).toBeUndefined();
      expect(rig.lateralRanks).toBeUndefined();
      expect(Object.keys(rig).sort()).toEqual([
        "hasLeft",
        "hasRight",
        "mobileCount",
        "mode",
      ]);
    }
    for (const count of [1, 2, 4, 6] as const) {
      const rig = rigProfile(patchOf(count, "wash-mobile"));
      expect(rig.trio).toBeUndefined();
      expect(rig.lateralRanks).toBeUndefined();
      expect(Object.keys(rig).sort()).toEqual([
        "hasLeft",
        "hasRight",
        "mobileCount",
        "mode",
      ]);
    }
  });

  test("le rang latéral suit l'ordre spatial et reste symétrique", () => {
    expect(lateralRankFor(0, 3)).toBe(-1);
    expect(lateralRankFor(1, 3)).toBe(0);
    expect(lateralRankFor(2, 3)).toBe(1);
    // L'ordre spatial seul porte le rang, sans doublon de centre possible.
    expect(lateralRankFor(1, 3)).toBe(0);
    expect(lateralRankFor(0, 3)).toBe(-1);
  });
});

describe("primitives : trois équipes distinctes au trio", () => {
  test("les trois washes mobiles portent les équipes 0, 1 et 2", () => {
    const patch = patchOf(3, "wash-mobile");
    const devices = spatialRoom(patch).fixtures;
    for (const primitive of SPATIAL_PRIMITIVES) {
      const directives = spatialDirectives({
        primitive,
        devices,
        beatIndex: 1,
        beatPhase: 0,
        ...trioParams(patch),
      });
      const teams = [...directives.values()].map((entry) => entry.team).sort();
      expect(teams).toEqual([0, 1, 2]);
    }
  });

  test("call-response et split font tourner les trois équipes", () => {
    const patch = patchOf(3, "wash-mobile");
    const devices = spatialRoom(patch).fixtures;
    for (const primitive of ["call-response", "split"] as const) {
      const leadersPerTeam = new Map<number, string[]>();
      for (const beatIndex of [0, 1, 2]) {
        const directives = spatialDirectives({
          primitive,
          devices,
          beatIndex,
          beatPhase: 0,
          cycleBeats: 3,
          ...trioParams(patch),
        });
        for (const [id, directive] of directives) {
          if (!directive.leader) continue;
          const team = directive.team;
          const list = leadersPerTeam.get(team) ?? [];
          list.push(id);
          leadersPerTeam.set(team, list);
        }
      }
      expect([...leadersPerTeam.keys()].sort()).toEqual([0, 1, 2]);
      for (const leaders of leadersPerTeam.values()) expect(leaders).toHaveLength(1);
    }
  });

  test("la symétrie du trio sépare la phase du centre de celle des ailes", () => {
    const patch = patchOf(3, "wash-mobile");
    const devices = spatialRoom(patch).fixtures;
    const directives = spatialDirectives({
      primitive: "symetrie",
      devices,
      beatIndex: 1,
      beatPhase: 0.2,
      cycleBeats: 4,
      ...trioParams(patch),
    });
    const left = directives.get(devices[0]!.fixtureId)!;
    const center = directives.get(devices[1]!.fixtureId)!;
    const right = directives.get(devices[2]!.fixtureId)!;
    expect(left.phase).toBeCloseTo(right.phase, 9);
    expect(center.phase).not.toBeCloseTo(left.phase, 6);
    expect(center.target.x).toBeCloseTo(0, 9);
    expect(left.target.x).toBeCloseTo(-right.target.x, 9);
  });

  test("un centre du call-response n'est pas un clone de la gauche", () => {
    const patch = patchOf(3, "wash-mobile");
    const devices = spatialRoom(patch).fixtures;
    const directives = spatialDirectives({
      primitive: "call-response",
      devices,
      beatIndex: 0,
      beatPhase: 0.25,
      cycleBeats: 3,
      ...trioParams(patch),
    });
    const left = directives.get(devices[0]!.fixtureId)!;
    const center = directives.get(devices[1]!.fixtureId)!;
    const right = directives.get(devices[2]!.fixtureId)!;
    expect(center.team).not.toBe(left.team);
    expect(center.team).not.toBe(right.team);
    expect(center.target.x).not.toBeCloseTo(left.target.x, 6);
    expect(center.direction).not.toBe(left.direction);
  });
});

function interleavedTrioPatch(): Patch {
  return patchWith([
    mobile("wash-gauche", "wash-mobile", -4, 1),
    fixedWash("fix-gauche", -2, 100),
    mobile("wash-centre", "wash-mobile", 0, 9),
    fixedWash("fix-droite", 2, 110),
    mobile("wash-droite", "wash-mobile", 4, 17),
  ]);
}

describe("trio avec washes fixes intercalés", () => {
  test("split utilise l'équipe du rang pour les washes et l'historique pour les fixes", () => {
    const patch = interleavedTrioPatch();
    const devices = spatialRoom(patch).fixtures;
    const ranks = rigProfile(patch).lateralRanks!;
    expect(rigProfile(patch).trio).toBe(true);
    const fixedIds = new Set(["fix-gauche", "fix-droite"]);
    for (const beatIndex of [0, 1, 2]) {
      const directives = spatialDirectives({
        primitive: "split",
        devices,
        beatIndex,
        beatPhase: 0,
        cycleBeats: 3,
        trio: true,
        lateralRanks: ranks,
      });
      const activeTeam = beatIndex;
      for (const entry of devices) {
        const directive = directives.get(entry.fixtureId)!;
        if (fixedIds.has(entry.fixtureId)) {
          const historical = spatialDirectives({
            primitive: "split",
            devices,
            beatIndex,
            beatPhase: 0,
            cycleBeats: 3,
          }).get(entry.fixtureId)!;
          expect(directive.team).toBe(historical.team);
          continue;
        }
        const expectedTeam = (Math.round(ranks[entry.fixtureId]!) + 1) as 0 | 1 | 2;
        expect(directive.team).toBe(expectedTeam);
        const active = expectedTeam === activeTeam;
        expect(directive.weight).toBe(active ? 1 : TUNING.chaseFloor);
        expect(directive.leader).toBe(active);
      }
    }
  });

  test("la couche wash compilée en look coupe suit le rang des washes", () => {
    const patch = interleavedTrioPatch();
    const plan = compileIntentions(["frapper", "theme"], {
      patch,
      beatIndex: 0,
      beatPhase: 0,
      seed: 4,
      time: 0,
      looks: [
        {
          start: 0,
          end: 20,
          phraseIndex: 0,
          look: "coupe",
          solo: "bascule",
          movement: "croisement",
        },
      ],
    });
    const weights = Object.fromEntries(
      plan.devices
        .filter((device) => device.capabilities.movement)
        .map((device) => [device.fixtureId, device.layers.wash.weight]),
    );
    expect(weights["wash-gauche"]).toBeCloseTo(1, 9);
    expect(weights["wash-centre"]).toBeCloseTo(TUNING.chaseFloor, 9);
    expect(weights["wash-droite"]).toBeCloseTo(TUNING.chaseFloor, 9);
  });

  test("les fixes gardent magnitude, phase et équipe historiques au trio", () => {
    const patch = interleavedTrioPatch();
    const devices = spatialRoom(patch).fixtures;
    const ranks = rigProfile(patch).lateralRanks!;
    for (const beatIndex of [0, 1, 2]) {
      const trio = spatialDirectives({
        primitive: "symetrie",
        devices,
        beatIndex,
        beatPhase: 0.2,
        cycleBeats: 4,
        trio: true,
        lateralRanks: ranks,
      });
      const historique = spatialDirectives({
        primitive: "symetrie",
        devices,
        beatIndex,
        beatPhase: 0.2,
        cycleBeats: 4,
      });
      for (const id of ["fix-gauche", "fix-droite"]) {
        expect(trio.get(id)).toEqual(historique.get(id));
      }
      const splitTrio = spatialDirectives({
        primitive: "split",
        devices,
        beatIndex,
        beatPhase: 0,
        cycleBeats: 3,
        trio: true,
        lateralRanks: ranks,
      });
      const splitHist = spatialDirectives({
        primitive: "split",
        devices,
        beatIndex,
        beatPhase: 0,
        cycleBeats: 3,
      });
      for (const id of ["fix-gauche", "fix-droite"]) {
        expect(splitTrio.get(id)!.team).toBe(splitHist.get(id)!.team);
      }
    }
  });
});

describe("identité stricte des setups autres que trois washes mobiles", () => {
  test("pour 1, 2, 4 et 6, wash mobile et lyre produisent les mêmes directives", () => {
    for (const count of [1, 2, 4, 6] as const) {
      const washRoom = spatialRoom(patchOf(count, "wash-mobile", "m"));
      const lyreRoom = spatialRoom(patchOf(count, "lyre", "m"));
      for (const primitive of SPATIAL_PRIMITIVES) {
        const a = spatialDirectives({
          primitive,
          devices: washRoom.fixtures,
          beatIndex: 5,
          beatPhase: 0.3,
        });
        const b = spatialDirectives({
          primitive,
          devices: lyreRoom.fixtures,
          beatIndex: 5,
          beatPhase: 0.3,
        });
        expect([...a]).toEqual([...b]);
        for (const directive of a.values()) {
          expect(directive.team === 0 || directive.team === 1).toBe(true);
        }
      }
    }
  });

  test("trois lyres gardent les deux équipes historiques", () => {
    const devices = spatialRoom(patchOf(3, "lyre")).fixtures;
    for (const primitive of SPATIAL_PRIMITIVES) {
      const directives = spatialDirectives({
        primitive,
        devices,
        beatIndex: 1,
        beatPhase: 0,
      });
      for (const directive of directives.values()) {
        expect(directive.team === 0 || directive.team === 1).toBe(true);
      }
    }
  });

  test("pour 1, 2, 4 et 6, le plan compilé ne change pas selon la catégorie mobile", () => {
    for (const count of [1, 2, 4, 6] as const) {
      const wash = compileIntentions(["frapper", "theme"], {
        patch: patchOf(count, "wash-mobile", "m"),
        beatIndex: 5,
        beatPhase: 0.3,
        seed: 4,
      });
      const lyre = compileIntentions(["frapper", "theme"], {
        patch: patchOf(count, "lyre", "m"),
        beatIndex: 5,
        beatPhase: 0.3,
        seed: 4,
      });
      expect(wash).toEqual(lyre);
    }
  });

  test("trois lyres ne prennent pas le chemin trio", () => {
    const wash = compileIntentions(["frapper", "theme"], {
      patch: patchOf(3, "wash-mobile"),
      beatIndex: 0,
      beatPhase: 0.2,
      seed: 4,
    });
    const lyre = compileIntentions(["frapper", "theme"], {
      patch: patchOf(3, "lyre"),
      beatIndex: 0,
      beatPhase: 0.2,
      seed: 4,
    });
    expect(wash).not.toEqual(lyre);
    const teams = new Set(
      lyre.devices
        .filter((device) => device.capabilities.movement)
        .map((device) => device.layers.movement.team),
    );
    for (const team of teams) expect(team === 0 || team === 1).toBe(true);
  });

  test("pour 1, 2, 4 et 6, la visée mobile ne dépend pas de la catégorie", () => {
    const frame = frameAt(3, 0.4);
    for (const count of [1, 2, 4, 6] as const) {
      const washPatch = patchOf(count, "wash-mobile", "m");
      const lyrePatch = patchOf(count, "lyre", "m");
      const washFixtures = spatialRoom(washPatch).fixtures;
      const lyreFixtures = spatialRoom(lyrePatch).fixtures;
      for (let index = 0; index < count; index += 1) {
        const base = {
          frame,
          figure: "vague" as const,
          deviceIndex: index,
          deviceCount: count,
          lateral: washFixtures[index]!.lateral,
        };
        const washTarget = mobileAimTarget({
          ...base,
          patch: washPatch,
          fixture: washPatch.fixtures.find((entry) => entry.id === washFixtures[index]!.fixtureId)!,
        });
        const lyreTarget = mobileAimTarget({
          ...base,
          patch: lyrePatch,
          fixture: lyrePatch.fixtures.find((entry) => entry.id === lyreFixtures[index]!.fixtureId)!,
        });
        expect(washTarget).toEqual(lyreTarget);
      }
    }
  });
  test("quatre washes dont un accent ne déclenchent jamais le trio", () => {
    const fixtures = WIDTHS[4]!.map((x, index) =>
      mobile(`wash-${index}`, "wash-mobile", x, 1 + index * 8),
    );
    fixtures[1] = withRole(fixtures[1]!, "accent");
    const patch = patchWith(fixtures);
    const rig = rigProfile(patch);
    expect(rig.trio).toBeUndefined();
    expect(rig.lateralRanks).toBeUndefined();
    const plan = compileIntentions(["frapper", "theme"], {
      patch,
      beatIndex: 0,
      beatPhase: 0,
      seed: 4,
    });
    const teams = plan.devices
      .filter((device) => device.capabilities.movement)
      .map((device) => device.layers.movement.team);
    for (const team of teams) expect(team === 0 || team === 1).toBe(true);
  });

  test("trois washes et un scanner restent hors trio", () => {
    const base = patchOf(3, "wash-mobile");
    const patch = patchWith([...base.fixtures, scanner("scan", 4)]);
    const rig = rigProfile(patch);
    expect(rig.trio).toBeUndefined();
    expect(rig.lateralRanks).toBeUndefined();
    const plan = compileIntentions(["frapper", "theme"], {
      patch,
      beatIndex: 0,
      beatPhase: 0,
      seed: 4,
    });
    const teams = plan.devices
      .filter((device) => device.capabilities.movement)
      .map((device) => device.layers.movement.team);
    expect(teams.length).toBeGreaterThan(0);
    for (const team of teams) expect(team === 0 || team === 1).toBe(true);
  });

  test("trois washes, un scanner et des fixes restent hors trio", () => {
    const base = patchOf(3, "wash-mobile");
    const patch = patchWith([
      ...base.fixtures,
      scanner("scan", 4),
      fixedWash("par-g", -4, 100),
      fixedWash("par-d", 4, 110),
    ]);
    expect(rigProfile(patch).trio).toBeUndefined();
    const plan = compileIntentions(["frapper", "theme"], {
      patch,
      beatIndex: 0,
      beatPhase: 0,
      seed: 4,
    });
    for (const device of plan.devices) {
      if (device.capabilities.movement) {
        expect(
          device.layers.movement.team === 0 || device.layers.movement.team === 1,
        ).toBe(true);
      }
    }
  });

  test("deux washes et un scanner ne forment pas un trio", () => {
    const patch = patchWith([
      mobile("wash-0", "wash-mobile", -3, 1),
      mobile("wash-1", "wash-mobile", 3, 9),
      scanner("scan", 0, 17),
    ]);
    expect(rigProfile(patch).trio).toBeUndefined();
    const plan = compileIntentions(["frapper", "theme"], {
      patch,
      beatIndex: 0,
      beatPhase: 0,
      seed: 4,
    });
    for (const device of plan.devices) {
      if (device.capabilities.movement) {
        expect(
          device.layers.movement.team === 0 || device.layers.movement.team === 1,
        ).toBe(true);
      }
    }
  });

  test("trois washes avec washes fixes activent le trio et gardent le plan cohérent", () => {
    const base = patchOf(3, "wash-mobile");
    const patch = patchWith([
      ...base.fixtures,
      fixedWash("par-g", -4, 100),
      fixedWash("par-d", 4, 110),
    ]);
    const rig = rigProfile(patch);
    expect(rig.trio).toBe(true);
    expect(rig.lateralRanks).toEqual({
      "wash-mobile-0": -1,
      "wash-mobile-1": 0,
      "wash-mobile-2": 1,
    });
    const plan = compileIntentions(["frapper", "theme"], {
      patch,
      beatIndex: 0,
      beatPhase: 0,
      seed: 4,
    });
    expect(plan.coverage.wash.length).toBeGreaterThan(3);
    for (const device of plan.devices) {
      if (!device.capabilities.movement) continue;
      const rank = rig.lateralRanks![device.fixtureId]!;
      expect(device.layers.movement.team).toBe((Math.round(rank) + 1) as 0 | 1 | 2);
    }
  });

});

describe("trio : accent, strobe et chorégraphie à trois", () => {
  test("accent et strobe tournent équitablement sur les trois washes mobiles", () => {
    const patch = patchOf(3, "wash-mobile");
    const counts: Record<string, number> = {};
    const excluded: string[] = [];
    for (const beatIndex of [0, 4, 8, 12, 16, 20]) {
      const plan = compileIntentions(["frapper", "theme"], {
        patch,
        beatIndex,
        beatPhase: 0,
        seed: 4,
      });
      for (const id of plan.coverage.accent) counts[id] = (counts[id] ?? 0) + 1;
      expect(plan.coverage.strobe.slice().sort()).toEqual(
        plan.coverage.accent.slice().sort(),
      );
      expect(plan.coverage.accent).toHaveLength(2);
      const missing = patch.fixtures
        .map((fixture) => fixture.id)
        .find((id) => !plan.coverage.accent.includes(id));
      excluded.push(missing!);
    }
    expect(excluded).toEqual([
      "wash-mobile-2",
      "wash-mobile-0",
      "wash-mobile-1",
      "wash-mobile-2",
      "wash-mobile-0",
      "wash-mobile-1",
    ]);
    expect(Object.keys(counts).sort()).toEqual([
      "wash-mobile-0",
      "wash-mobile-1",
      "wash-mobile-2",
    ]);
    for (const count of Object.values(counts)) expect(count).toBe(4);
  });

  test("le côté d'accent tourne réellement et pilote le centre du trio", () => {
    const patch = patchOf(3, "wash-mobile");
    const expected = new Map<number, -1 | 0 | 1>([
      [0, 1],
      [2, 0],
      [4, -1],
    ]);
    for (const [phraseIndex, side] of expected) {
      const plan = compileIntentions(["frapper", "theme"], {
        patch,
        beatIndex: 0,
        beatPhase: 0,
        seed: 4,
        time: 0,
        looks: [
          {
            start: 0,
            end: 20,
            phraseIndex,
            look: "coupe",
            solo: "bascule",
            movement: "croisement",
          },
        ],
      });
      const center = plan.devices.find(
        (device) => device.fixtureId === "wash-mobile-1",
      )!;
      expect(center.layers.accent.side).toBe(side);
      expect(center.layers.strobe.side).toBe(side);
    }
  });

  test("trois washes proches du centre gardent trois rangs et trois côtés", () => {
    const patch = patchWith([
      mobile("wash-0", "wash-mobile", -0.1, 1),
      mobile("wash-1", "wash-mobile", 0, 9),
      mobile("wash-2", "wash-mobile", 0.1, 17),
    ]);
    const rig = rigProfile(patch);
    expect(rig.trio).toBe(true);
    expect(rig.lateralRanks).toEqual({ "wash-0": -1, "wash-1": 0, "wash-2": 1 });
    const seen = new Set<string>();
    for (const beatIndex of [0, 4, 8]) {
      const plan = compileIntentions(["frapper", "theme"], {
        patch,
        beatIndex,
        beatPhase: 0,
        seed: 4,
      });
      expect(plan.coverage.accent).toHaveLength(2);
      for (const id of plan.coverage.accent) seen.add(id);
    }
    expect([...seen].sort()).toEqual(["wash-0", "wash-1", "wash-2"]);
  });

  test("au trio, les côtés d'accent couvrent gauche, centre et droite", () => {
    const patch = patchOf(3, "wash-mobile");
    const sides = new Set<number>();
    for (const beatIndex of [0, 4, 8]) {
      const plan = compileIntentions(["frapper", "theme"], {
        patch,
        beatIndex,
        beatPhase: 0,
        seed: 4,
      });
      for (const device of plan.devices) {
        if (device.layers.accent.active) sides.add(device.layers.accent.side);
      }
    }
    expect([...sides].sort()).toEqual([-1, 0, 1]);
  });

  test("à trois washes mobiles, le centre vise autre chose que la gauche", () => {
    const patch = patchOf(3, "wash-mobile");
    const room = spatialRoom(patch);
    const frame = frameAt(3, 0.4);
    const target = (index: number, figure: "vague" | "cercle" | "balayage" | "croisement") =>
      mobileAimTarget({
        patch,
        fixture: patch.fixtures.find(
          (entry) => entry.id === room.fixtures[index]!.fixtureId,
        )!,
        frame,
        figure,
        deviceIndex: index,
        deviceCount: 3,
        lateral: room.fixtures[index]!.lateral,
      });
    for (const figure of ["vague", "cercle", "balayage", "croisement"] as const) {
      const left = target(0, figure);
      const center = target(1, figure);
      const right = target(2, figure);
      const distance = (a: typeof left, b: typeof left) =>
        Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
      expect(distance(center, left)).toBeGreaterThan(0.05);
      expect(distance(center, right)).toBeGreaterThan(0.05);
    }
  });
});
