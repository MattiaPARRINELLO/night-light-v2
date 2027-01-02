/**
 * Chorégraphie trio des têtes mobiles (issue #384, piste 2).
 *
 * Ces tests couvrent la rotation du meneur, les trois pôles et couloirs, les
 * phases à 120°, le centre distinct en traversée et croisement, ainsi que les
 * sauts de drop exclusifs. Tout ce qui sort du prédicat trio doit rester
 * strictement sur le chemin historique.
 */

import { describe, expect, test } from "bun:test";

import { angularDeltaDeg } from "../../src/core/dmx/aim";
import { compileIntentions } from "../../src/core/dmx/compiler";
import {
  duoLeadWeight,
  mobileAim,
  mobileAimTarget,
  rotationLeadWeight,
  solveMobilePose,
  spreadPhase,
  trioPhaseOffset,
  trioSnapOrder,
} from "../../src/core/dmx/mobileShow";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { rigProfile } from "../../src/core/dmx/rig";
import { spatialRoom } from "../../src/core/dmx/spatial";
import type { CueMovementLayer } from "../../src/core/dmx/compiler";
import type { Fixture, FixtureCategory, Patch } from "../../src/core/dmx/types";
import type { FrameState } from "../../src/core/families/types";

function mobile(
  id: string,
  x: number,
  base = 1,
  category: FixtureCategory = "wash-mobile",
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
      position: { x, y: 3, z: 0 },
      mount: "pont",
      orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 360, tiltRangeDeg: 180 },
      invert: { pan: false, tilt: false },
    },
  };
}

function patchWith(fixtures: Fixture[]): Patch {
  return { ...createEmptyPatch(), fixtures, screenEnabled: false };
}

function trioPatch(): Patch {
  return patchWith([
    mobile("wash-gauche", -4, 1),
    mobile("wash-centre", 0, 9),
    mobile("wash-droite", 4, 17),
  ]);
}

function frameAt(
  beatIndex: number,
  beatPhase = 0,
  overrides: Partial<FrameState> = {},
): FrameState {
  const phraseIndex = Math.floor(beatIndex / 16);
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
    phraseIndex,
    beatInPhrase: beatIndex - phraseIndex * 16,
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
    ...overrides,
  } as unknown as FrameState;
}

function distance(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function targetsFor(
  patch: Patch,
  frame: FrameState,
  figure: "vague" | "balayage" | "croisement" | "cercle" | "plafond",
  layer?: CueMovementLayer | null,
) {
  const room = spatialRoom(patch);
  return room.fixtures.map((entry, index) =>
    mobileAimTarget({
      patch,
      fixture: patch.fixtures.find((fixture) => fixture.id === entry.fixtureId)!,
      frame,
      figure,
      deviceIndex: index,
      deviceCount: room.fixtures.length,
      lateral: entry.lateral,
      layer: layer ?? null,
    }),
  );
}

describe("rotation du meneur du trio", () => {
  test("chaque rang mène à son tour sur la grille de la mesure", () => {
    const meter = { meterBeats: 4 };
    expect(rotationLeadWeight(0, 3, 0, meter)).toBe(1);
    expect(rotationLeadWeight(1, 3, 0, meter)).toBe(0);
    expect(rotationLeadWeight(2, 3, 0, meter)).toBe(0);
    expect(rotationLeadWeight(1, 3, 8, meter)).toBe(1);
    expect(rotationLeadWeight(2, 3, 16, meter)).toBe(1);
    expect(rotationLeadWeight(0, 3, 24, meter)).toBe(1);
    // En 3/4, deux mesures valent six temps et la boucle dure seize temps.
    expect(rotationLeadWeight(1, 3, 6, { meterBeats: 3 })).toBe(1);
    expect(rotationLeadWeight(2, 3, 12, { meterBeats: 3 })).toBe(1);
    expect(rotationLeadWeight(0, 3, 18, { meterBeats: 3 })).toBe(1);
  });

  test("la passation est progressive et la somme des poids reste un", () => {
    for (const beats of [7.5, 8, 15, 15.8, 23.5]) {
      const weights = [0, 1, 2].map((slot) =>
        rotationLeadWeight(slot, 3, beats, { meterBeats: 4 }),
      );
      expect(weights.reduce((sum, value) => sum + value, 0)).toBeCloseTo(1, 9);
      for (const weight of weights) {
        expect(weight).toBeGreaterThanOrEqual(0);
        expect(weight).toBeLessThanOrEqual(1);
      }
    }
    const transition = rotationLeadWeight(0, 3, 7, { meterBeats: 4 });
    expect(transition).toBeGreaterThan(0);
    expect(transition).toBeLessThan(1);
  });

  test("duoLeadWeight à deux têtes garde exactement la formule historique", () => {
    const historical = (deviceIndex: number, beats: number, meter = 4): number => {
      const unit = 2 * meter;
      const span = 2 * unit;
      const transition = Math.min(meter, Math.max(1, unit * 0.25));
      const phase = ((beats % span) + span) % span;
      let first: number;
      if (phase < unit - transition) first = 1;
      else if (phase < unit) {
        const x = (phase - (unit - transition)) / transition;
        const smooth = x * x * x * (x * (x * 6 - 15) + 10);
        first = 1 - smooth;
      } else if (phase < span - transition) first = 0;
      else {
        const x = (phase - (span - transition)) / transition;
        first = x * x * x * (x * (x * 6 - 15) + 10);
      }
      return deviceIndex % 2 === 0 ? first : 1 - first;
    };
    for (const meter of [3, 4]) {
      for (let beats = 0; beats <= 40; beats += 1) {
        for (const deviceIndex of [0, 1]) {
          expect(duoLeadWeight(deviceIndex, beats, { meterBeats: meter })).toBe(
            historical(deviceIndex, beats, meter),
          );
        }
      }
    }
  });

  test("seule la tête de service balaie, chacune à son tour", () => {
    const patch = trioPatch();
    const room = spatialRoom(patch);
    const sweepAt = (rankIndex: number, beats: number) => {
      const fixture = patch.fixtures.find(
        (entry) => entry.id === room.fixtures[rankIndex]!.fixtureId,
      )!;
      const frame = frameAt(Math.floor(beats), beats - Math.floor(beats));
      const pose = mobileAim({
        patch,
        fixture,
        frame,
        figure: "balayage",
        deviceIndex: rankIndex,
        deviceCount: 3,
        lateral: room.fixtures[rankIndex]!.lateral,
      });
      const base = solveMobilePose(fixture, pose.target);
      return Math.abs(pose.panMotorDeg - base.panMotorDeg);
    };
    // Temps 2, 10 et 18 : chaque rang est meneur dans sa propre fenêtre.
    for (const [rankIndex, beats] of [
      [0, 2],
      [1, 10],
      [2, 18],
    ] as const) {
      expect(sweepAt(rankIndex, beats)).toBeGreaterThan(0.05);
      for (const other of [0, 1, 2]) {
        if (other === rankIndex) continue;
        expect(sweepAt(other, beats)).toBeCloseTo(0, 6);
      }
    }
  });
});

describe("trois pôles et phases du trio", () => {
  test("trois phases symétriques sans collision angulaire", () => {
    const offsets = [-1, 0, 1].map((rank) => trioPhaseOffset(rank));
    expect(offsets[0]).toBeCloseTo((-2 * Math.PI) / 3, 12);
    expect(offsets[1]).toBe(0);
    expect(offsets[2]).toBeCloseTo((2 * Math.PI) / 3, 12);
    const circularGap = (a: number, b: number) => {
      const raw = Math.abs(a - b) % (2 * Math.PI);
      return Math.min(raw, 2 * Math.PI - raw);
    };
    expect(circularGap(offsets[0]!, offsets[1]!)).toBeGreaterThanOrEqual(Math.PI / 3);
    expect(circularGap(offsets[1]!, offsets[2]!)).toBeGreaterThanOrEqual(Math.PI / 3);
    expect(circularGap(offsets[0]!, offsets[2]!)).toBeGreaterThanOrEqual(Math.PI / 3);
  });

  test("les trois têtes occupent trois cibles distinctes en vague", () => {
    const patch = trioPatch();
    for (const beat of [0, 2, 4, 6, 9]) {
      const [left, center, right] = targetsFor(patch, frameAt(beat, 0.3), "vague");
      expect(distance(left!, center!)).toBeGreaterThan(0.1);
      expect(distance(center!, right!)).toBeGreaterThan(0.1);
      expect(distance(left!, right!)).toBeGreaterThan(0.1);
    }
  });

  test("les pôles de troupe sont symétriques et le centre reste central", () => {
    const patch = trioPatch();
    // Passage de la main de la droite vers la gauche : les deux ailes mènent à
    // égalité, seul l'écart de pôle peut donc creuser les cibles.
    const frame = frameAt(23, 0);
    const targets = targetsFor(patch, frame, "cercle");
    const left = targets[0]!;
    const center = targets[1]!;
    const right = targets[2]!;
    expect(distance(left, center)).toBeGreaterThan(0.1);
    expect(distance(center, right)).toBeGreaterThan(0.1);
    expect(left.x).toBeLessThan(0);
    expect(right.x).toBeGreaterThan(0);
    expect(Math.abs(left.x + right.x)).toBeLessThan(0.05);
    expect(Math.abs(center.x)).toBeLessThan(Math.abs(left.x));
    expect(Math.abs(center.x)).toBeLessThan(Math.abs(right.x));
  });

  test("chaque tête mène à son tour et son pull change réellement la cible", () => {
    const patch = trioPatch();
    const room = spatialRoom(patch);
    const poles = [
      { x: -patch.zone.area.radius * 0.85, y: patch.zone.height, z: 0 },
      { x: 0, y: patch.zone.height, z: 0 },
      { x: patch.zone.area.radius * 0.85, y: patch.zone.height, z: 0 },
    ];
    const target = (
      rankIndex: number,
      beats: number,
      deviceCount = 3,
    ) =>
      mobileAimTarget({
        patch,
        fixture: patch.fixtures.find(
          (entry) => entry.id === room.fixtures[rankIndex]!.fixtureId,
        )!,
        frame: frameAt(beats, 0),
        figure: "vague",
        deviceIndex: rankIndex,
        deviceCount,
        lateral: room.fixtures[rankIndex]!.lateral,
      });
    // Même avancement de figure (temps 2, 10 et 18 modulo 4) : seul le meneur
    // change d'un rang à l'autre.
    const leadBeats = [1, 9, 17] as const;
    for (let rankIndex = 0; rankIndex < 3; rankIndex += 1) {
      const leaderBeat = leadBeats[rankIndex]!;
      const followerBeat = leadBeats[(rankIndex + 1) % 3]!;
      const leaderTarget = target(rankIndex, leaderBeat);
      const followerTarget = target(rankIndex, followerBeat);
      // Le passage de main déplace réellement la cible sur la grille.
      expect(distance(leaderTarget, followerTarget)).toBeGreaterThan(0.03);
      // Tête de service : plus loin de son pôle que lorsqu'elle suit.
      const pole = poles[rankIndex]!;
      expect(distance(leaderTarget, pole)).toBeGreaterThan(
        distance(followerTarget, pole) + 0.01,
      );
      const targets = targetsFor(patch, frameAt(leaderBeat, 0), "vague");
      expect(distance(targets[0]!, targets[1]!)).toBeGreaterThan(0.02);
      expect(distance(targets[1]!, targets[2]!)).toBeGreaterThan(0.02);
    }
  });

  test("spreadPhase et angularSweep portent les phases symétriques réelles", () => {
    const patch = trioPatch();
    const room = spatialRoom(patch);
    const frame = frameAt(2, 0);
    const phases = [0, 1, 2].map((rankIndex) =>
      spreadPhase({
        patch,
        fixture: patch.fixtures.find(
          (entry) => entry.id === room.fixtures[rankIndex]!.fixtureId,
        )!,
        frame,
        figure: "vague",
        deviceIndex: rankIndex,
        deviceCount: 3,
        lateral: room.fixtures[rankIndex]!.lateral,
      }),
    );
    expect(phases[0]).toBeCloseTo((-2 * Math.PI) / 3, 9);
    expect(phases[1]).toBeCloseTo(0, 9);
    expect(phases[2]).toBeCloseTo((2 * Math.PI) / 3, 9);
    const circularGap = (a: number, b: number) => {
      const raw = Math.abs(a - b) % (2 * Math.PI);
      return Math.min(raw, 2 * Math.PI - raw);
    };
    for (let i = 0; i < 3; i += 1) {
      for (let j = i + 1; j < 3; j += 1) {
        expect(circularGap(phases[i]!, phases[j]!)).toBeGreaterThanOrEqual(Math.PI / 3);
      }
    }
    // Le balayage réel : pan moteur moins la pose de base au temps de service
    // de chaque rang, comparé au sinus attendu à 120°.
    const cycleBeats = frame.meterBeats! * 8;
    const expected = [-1, 0, 1].map((rank) =>
      Math.sin((2 * Math.PI * leadBeatsFor(rank)) / cycleBeats + trioPhaseOffset(rank)),
    );
    const actual = [-1, 0, 1].map((rank) => {
      const rankIndex = rank + 1;
      const fixture = patch.fixtures.find(
        (entry) => entry.id === room.fixtures[rankIndex]!.fixtureId,
      )!;
      const beats = leadBeatsFor(rank);
      const beatIndex = Math.floor(beats);
      const pose = mobileAim({
        patch,
        fixture,
        frame: frameAt(beatIndex, beats - beatIndex),
        figure: "balayage",
        deviceIndex: rankIndex,
        deviceCount: 3,
        lateral: room.fixtures[rankIndex]!.lateral,
      });
      const base = solveMobilePose(fixture, pose.target);
      return angularDeltaDeg(base.panMotorDeg, pose.panMotorDeg);
    });
    const scale = actual[0]! / expected[0]!;
    expect(Math.abs(scale)).toBeGreaterThan(1);
    for (let i = 0; i < 3; i += 1) {
      expect(actual[i]!).toBeCloseTo(expected[i]! * scale, 4);
    }
  });
});

function leadBeatsFor(rank: number): number {
  // Le rang -1 (gauche) mène aux temps 0..8, le centre 8..16, la droite 16..24.
  return (rank + 1) * 8 + 1;
}

describe("traversée, croisement et sauts du trio", () => {
  test("traversée : le centre a son propre couloir, distinct des ailes", () => {
    const patch = trioPatch();
    for (const beat of [0, 1, 2, 3, 4, 5]) {
      const [left, center, right] = targetsFor(patch, frameAt(beat, 0.25), "balayage");
      expect(distance(left!, center!)).toBeGreaterThan(0.15);
      expect(distance(center!, right!)).toBeGreaterThan(0.15);
      expect(distance(left!, right!)).toBeGreaterThan(0.15);
    }
  });

  test("croisement : les trois rangs croisent sur trois couloirs", () => {
    const patch = trioPatch();
    const centers: Array<{ x: number; y: number; z: number }> = [];
    const lefts: Array<{ x: number; y: number; z: number }> = [];
    const all = new Set<string>();
    for (const beat of [0, 2, 4, 6, 8, 10, 12, 14]) {
      const [left, center, right] = targetsFor(patch, frameAt(beat, 0.4), "croisement");
      expect(distance(center!, left!)).toBeGreaterThan(0.15);
      expect(distance(center!, right!)).toBeGreaterThan(0.15);
      expect(distance(left!, right!)).toBeGreaterThan(0.15);
      centers.push(center!);
      lefts.push(left!);
      all.add(`${left!.x.toFixed(3)}:${left!.z.toFixed(3)}`);
      all.add(`${center!.x.toFixed(3)}:${center!.z.toFixed(3)}`);
      all.add(`${right!.x.toFixed(3)}:${right!.z.toFixed(3)}`);
    }
    const span = (points: Array<{ x: number; y: number; z: number }>) => {
      let max = 0;
      for (let i = 0; i < points.length; i += 1) {
        for (let j = i + 1; j < points.length; j += 1) {
          max = Math.max(max, distance(points[i]!, points[j]!));
        }
      }
      return max;
    };
    expect(all.size).toBeGreaterThan(12);
    expect(span(centers)).toBeGreaterThan(0.15);
    expect(span(lefts)).toBeGreaterThan(0.25);
  });

  test("croisement : les cibles des ailes sont symétriques gauche/droite", () => {
    const patch = trioPatch();
    // Fenêtre où le centre mène : les deux ailes ont le même pull et la même
    // évolution ; on cherche le passage où leurs phases opposées se croisent.
    let bestError = Infinity;
    let bestMirror: Array<{ x: number; y: number; z: number }> | null = null;
    for (let step = 0; step <= 250; step += 1) {
      const beats = 8.5 + step * 0.02;
      const beatIndex = Math.floor(beats);
      const targets = targetsFor(
        patch,
        frameAt(beatIndex, beats - beatIndex),
        "croisement",
      );
      const left = targets[0]!;
      const right = targets[2]!;
      const error = Math.hypot(left.x + right.x, left.y - right.y, left.z - right.z);
      if (error < bestError) {
        bestError = error;
        bestMirror = [left, right];
      }
    }
    expect(bestError).toBeLessThan(0.05);
    expect(bestMirror).not.toBeNull();
    expect(bestMirror![0]!.x).toBeLessThan(0);
    expect(bestMirror![1]!.x).toBeGreaterThan(0);
  });

  test("sauts de drop : séquences distinctes, déterministes et stables", () => {
    const patch = trioPatch();
    const room = spatialRoom(patch);
    const dropFrame = (beatIndex: number, beatPhase: number, overrides: Partial<FrameState> = {}) =>
      frameAt(beatIndex, beatPhase, {
        scene: {
          ...frameAt(0, 0).scene,
          role: "drop",
          reason: "drop",
          start: 0,
          end: 40,
        },
        drop: 1,
        ...overrides,
      });
    const snapTargets = (frame: FrameState) =>
      room.fixtures.map((entry, index) =>
        mobileAimTarget({
          patch,
          fixture: patch.fixtures.find((fixture) => fixture.id === entry.fixtureId)!,
          frame,
          figure: "balayage",
          deviceIndex: index,
          deviceCount: 3,
          lateral: entry.lateral,
        }),
      );
    for (const beat of [0, 1, 2]) {
      const targets = snapTargets(dropFrame(beat, 0.1));
      expect(distance(targets[0]!, targets[1]!)).toBeGreaterThan(0.05);
      expect(distance(targets[1]!, targets[2]!)).toBeGreaterThan(0.05);
      expect(distance(targets[0]!, targets[2]!)).toBeGreaterThan(0.05);
    }
    const first = snapTargets(dropFrame(0, 0.1));
    expect(snapTargets(dropFrame(0, 0.1))).toEqual(first);
    // La séquence ne dépend ni de l'énergie ni de la graine.
    const shifted = snapTargets(dropFrame(0, 0.1, { energy: 0.2, seed: 11 }));
    expect(shifted).toEqual(first);
    // Stabilité pendant le temps : la cible ne bouge pas au milieu du temps.
    const early = snapTargets(dropFrame(0, 0.1));
    const late = snapTargets(dropFrame(0, 0.4));
    for (let index = 0; index < early.length; index += 1) {
      expect(distance(early[index]!, late[index]!)).toBeLessThan(1e-9);
    }
  });

  test("sauts de drop : pools identiques garantissent des cibles exclusives", () => {
    // Trois appareils exactement superposés : leurs pools atteignables sont
    // identiques, seuls les rangs du profil trio les distinguent.
    const patch = patchWith([
      mobile("same-a", 0, 1),
      mobile("same-b", 0, 9),
      mobile("same-c", 0, 17),
    ]);
    const room = spatialRoom(patch);
    const dropFrame = frameAt(0, 0.1, {
      scene: {
        ...frameAt(0, 0).scene,
        role: "drop",
        reason: "drop",
        start: 0,
        end: 40,
      },
      drop: 1,
    });
    const targets = room.fixtures.map((entry, index) =>
      mobileAimTarget({
        patch,
        fixture: patch.fixtures.find((fixture) => fixture.id === entry.fixtureId)!,
        frame: dropFrame,
        figure: "balayage",
        deviceIndex: index,
        deviceCount: 3,
        lateral: entry.lateral,
      }),
    );
    expect(distance(targets[0]!, targets[1]!)).toBeGreaterThan(0.01);
    expect(distance(targets[1]!, targets[2]!)).toBeGreaterThan(0.01);
    expect(distance(targets[0]!, targets[2]!)).toBeGreaterThan(0.01);
  });

  test("trioSnapOrder gère les petits pools sans réutiliser le même ordre", () => {
    expect(trioSnapOrder(["a", "b"], 0)).toEqual(["a", "b"]);
    expect(trioSnapOrder(["a", "b"], 1)).toEqual(["b", "a"]);
    expect(trioSnapOrder(["a", "b"], 2)).toEqual(["b", "a"]);
    expect(trioSnapOrder(["a"], 0)).toEqual(["a"]);
    expect(trioSnapOrder(["a"], 1)).toEqual(["a"]);
    expect(trioSnapOrder(["a"], 2)).toEqual(["a"]);
    expect(trioSnapOrder([], 0)).toEqual([]);
    expect(trioSnapOrder(["a", "b", "c"], 0)).toEqual(["a"]);
    expect(trioSnapOrder(["a", "b", "c"], 1)).toEqual(["b"]);
    expect(trioSnapOrder(["a", "b", "c"], 2)).toEqual(["c"]);
  });
});

describe("continuité avec couche compilée opposition", () => {
  test("la bascule de leader ne fait pas sauter la cible de troupe", () => {
    const patch = trioPatch();
    const room = spatialRoom(patch);
    const rankOf = (fixtureId: string) =>
      room.fixtures.findIndex((entry) => entry.fixtureId === fixtureId);
    const previous = new Map<string, { x: number; y: number; z: number }>();
    const previousLeader = new Map<string, boolean>();
    let flips = 0;
    let maxJump = 0;
    for (let step = 0; step <= 200; step += 1) {
      const beats = step * 0.02;
      const beatIndex = Math.floor(beats);
      const beatPhase = beats - beatIndex;
      const plan = compileIntentions(["frapper", "theme"], {
        patch,
        beatIndex,
        beatPhase,
        seed: 4,
        time: beats * 0.5,
        looks: [
          {
            start: 0,
            end: 20,
            phraseIndex: 0,
            look: "coupe",
            solo: "bascule",
            movement: "cercle",
          },
        ],
      });
      const frame = frameAt(beatIndex, beatPhase);
      for (const device of plan.devices) {
        if (!device.capabilities.movement) continue;
        const layer = device.layers.movement;
        expect(layer.primitive).toBe("opposition");
        const rankIndex = rankOf(device.fixtureId);
        const fixture = patch.fixtures.find((entry) => entry.id === device.fixtureId)!;
        const leaderBefore = previousLeader.get(device.fixtureId);
        if (leaderBefore !== undefined && leaderBefore !== layer.leader) flips += 1;
        previousLeader.set(device.fixtureId, layer.leader);
        const target = mobileAimTarget({
          patch,
          fixture,
          frame,
          figure: "cercle",
          deviceIndex: rankIndex,
          deviceCount: 3,
          lateral: room.fixtures[rankIndex]!.lateral,
          layer,
        });
        const before = previous.get(device.fixtureId);
        if (before !== undefined) {
          maxJump = Math.max(maxJump, distance(before, target));
        }
        previous.set(device.fixtureId, target);
      }
    }
    expect(flips).toBeGreaterThanOrEqual(2);
    expect(maxJump).toBeLessThan(0.12);
  });
});

describe("hors trio : identité et non-activation", () => {
  test("trois washes plus un scanner ne déclenchent jamais le trio", () => {
    const base = trioPatch();
    const patch = patchWith([...base.fixtures, mobile("scan", 4.5, 60, "scanner")]);
    const rig = rigProfile(patch);
    expect(rig.trio).toBeUndefined();
    expect(rig.lateralRanks).toBeUndefined();
    const fixture = patch.fixtures[0]!;
    const frame = frameAt(9, 0.4);
    const input = {
      patch,
      fixture,
      frame,
      figure: "balayage" as const,
      deviceIndex: 0,
      deviceCount: 3,
      lateral: -1,
    };
    const implicit = mobileAimTarget(input);
    const explicit = mobileAimTarget({ ...input, trio: false });
    const forcedTrue = mobileAimTarget({ ...input, trio: true });
    // Référence historique figée hors trio : le drapeau true sur un patch qui
    // n'est pas un trio de trois washes mobiles doit rester sans effet.
    const historical = {
      x: 0.4896,
      y: 1.5099129729069685,
      z: -0.2635754810004621,
    };
    for (const target of [implicit, explicit, forcedTrue]) {
      expect(target.x).toBeCloseTo(historical.x, 9);
      expect(target.y).toBeCloseTo(historical.y, 9);
      expect(target.z).toBeCloseTo(historical.z, 9);
    }
    expect(implicit).toEqual(explicit);
    expect(forcedTrue).toEqual(explicit);
  });

  test("1, 2, 4 et 6 têtes gardent leurs phases et cibles historiques", () => {
    const historicalByCount: Record<number, { x: number; y: number; z: number }> = {
      1: {
        x: 0.17415410804675804,
        y: 1.5491586950329317,
        z: 0.49347783555348607,
      },
      2: {
        x: 0.4901784506976504,
        y: 1.8010909685233052,
        z: 0.6711811561139912,
      },
      4: {
        x: 1.340557043665641,
        y: 2.069203945922374,
        z: 1.244359612764924,
      },
      6: {
        x: 1.4155738839965077,
        y: 2.101056287998172,
        z: 1.3139932973783837,
      },
    };
    for (const count of [1, 2, 4, 6] as const) {
      const widths: Record<number, number[]> = {
        1: [0],
        2: [-3, 3],
        4: [-4, -1.3, 1.3, 4],
        6: [-4.2, -2.5, -0.8, 0.8, 2.5, 4.2],
      };
      const patch = patchWith(
        widths[count]!.map((x, index) => mobile(`m-${index}`, x, 1 + index * 8)),
      );
      const rig = rigProfile(patch);
      expect(rig.trio).toBeUndefined();
      const fixture = patch.fixtures[0]!;
      const frame = frameAt(5, 0.25);
      const base = mobileAimTarget({
        patch,
        fixture,
        frame,
        figure: "vague",
        deviceIndex: 0,
        deviceCount: count,
        lateral: -1,
        trio: false,
      });
      expect(
        mobileAimTarget({
          patch,
          fixture,
          frame,
          figure: "vague",
          deviceIndex: 0,
          deviceCount: count,
          lateral: -1,
        }),
      ).toEqual(base);
      const frozen = historicalByCount[count]!;
      expect(base.x).toBeCloseTo(frozen.x, 9);
      expect(base.y).toBeCloseTo(frozen.y, 9);
      expect(base.z).toBeCloseTo(frozen.z, 9);
    }
  });
});
