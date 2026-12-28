import { describe, expect, test } from "bun:test";

import type { CueMovementLayer } from "../../src/core/dmx/compiler";
import type { LightArc } from "../../src/core/dmx/arc";
import {
  duoLeadWeight,
  mobileAim,
  mobileAimTarget,
  solveMobilePose,
} from "../../src/core/dmx/mobileShow";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { instantiateTemplate, TEMPLATES } from "../../src/core/dmx/templates";
import type { Fixture, Patch } from "../../src/core/dmx/types";
import type { FrameState } from "../../src/core/families/types";

function sideWash(panRangeDeg = 360): { patch: Patch; fixture: Fixture } {
  const patch = createEmptyPatch();
  patch.zone = { area: { center: { x: 0, z: 0 }, radius: 2.4 }, dead: null, height: 1.5 };
  const template = TEMPLATES.find((entry) => entry.id === "wash-rgbw-11ch")!;
  const fixture = instantiateTemplate(template, 1, "wash-mobile");
  fixture.placement.position = { x: 5, y: 0, z: 0 };
  fixture.placement.mount = "sol";
  fixture.placement.orientation = {
    panZeroDeg: 73.8,
    tiltZeroDeg: 5.4,
    panRangeDeg,
    tiltRangeDeg: 180,
  };
  patch.fixtures = [fixture];
  return { patch, fixture };
}

function frameOf(overrides: Partial<FrameState> = {}): FrameState {
  const beatIndex = overrides.beatIndex ?? 0;
  const beatPhase = overrides.beatPhase ?? 0;
  return {
    t: beatIndex * 0.5 + beatPhase * 0.5,
    width: 800,
    height: 600,
    dpr: 1,
    scene: {
      role: "couplet",
      mood: "energetique",
      reason: "ouverture",
      index: 0,
      start: 0,
      end: 10,
      family: "nappe",
      variant: "x",
    } as unknown as FrameState["scene"],
    palette: { hue: 0, accent: 120, saturation: 1 } as unknown as FrameState["palette"],
    energy: 0.6,
    bass: 0.5,
    mid: 0.4,
    high: 0.3,
    beat: 0.5,
    beatPhase,
    beatIndex,
    build: 0,
    buildStrength: 0,
    drop: 0,
    beatAge: 0,
    dropAge: 0,
    surge: 0,
    intensity: 1,
    alpha: 1,
    reduced: false,
    ...overrides,
  } as unknown as FrameState;
}

describe("chorégraphie mobile sur points de visée", () => {
  test("un balayage latéral fait vraiment tourner le pan de la tête", () => {
    const { patch, fixture } = sideWash();
    let minPan = Infinity;
    let maxPan = -Infinity;
    for (let step = 0; step < 16; step += 1) {
      const beats = step / 4;
      const beatIndex = Math.floor(beats);
      const pose = mobileAim({
        patch,
        fixture,
        frame: frameOf({ beatIndex, beatPhase: beats - beatIndex }),
        figure: "balayage",
        deviceIndex: 0,
        deviceCount: 1,
      });
      minPan = Math.min(minPan, pose.panMotorDeg);
      maxPan = Math.max(maxPan, pose.panMotorDeg);
    }
    expect(maxPan - minPan).toBeGreaterThan(25);
  });

  test("un accent mobile se déplace par sauts plutôt qu'en balayage continu", () => {
    const { patch, fixture } = sideWash();
    fixture.role = "accent";
    const a = mobileAimTarget({
      patch,
      fixture,
      frame: frameOf({ beatIndex: 4, beatPhase: 0.8 }),
      figure: "balayage",
      deviceIndex: 0,
      deviceCount: 1,
    });
    const b = mobileAimTarget({
      patch,
      fixture,
      frame: frameOf({ beatIndex: 4, beatPhase: 0.9 }),
      figure: "balayage",
      deviceIndex: 0,
      deviceCount: 1,
    });
    expect(a).toEqual(b);
  });

  test("deux têtes en traversée gardent chacune le balayage complet", () => {
    const { patch, fixture } = sideWash();
    for (const deviceIndex of [0, 1]) {
      let minPan = Infinity;
      let maxPan = -Infinity;
      for (let step = 0; step < 64; step += 1) {
        const beats = step / 4;
        const beatIndex = Math.floor(beats);
        const pose = mobileAim({
          patch,
          fixture,
          frame: frameOf({ beatIndex, beatPhase: beats - beatIndex }),
          figure: "balayage",
          deviceIndex,
          deviceCount: 2,
          lateral: deviceIndex === 0 ? -1 : 1,
        });
        minPan = Math.min(minPan, pose.panMotorDeg);
        maxPan = Math.max(maxPan, pose.panMotorDeg);
      }
      expect(maxPan - minPan).toBeGreaterThan(25);
    }
  });

  test("les figures montent en hauteur au lieu de rester dans un plan", () => {
    const { patch, fixture } = sideWash();
    const heights: number[] = [];
    for (let beat = 0; beat < 8; beat += 1) {
      for (const phase of [0, 0.5]) {
        const target = mobileAimTarget({
          patch,
          fixture,
          frame: frameOf({ beatIndex: beat, beatPhase: phase }),
          figure: "vague",
          deviceIndex: 0,
          deviceCount: 1,
        });
        heights.push(target.y);
      }
    }
    expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(0.8);
  });

  test("chaque figure produit une cible différente au même instant", () => {
    const { patch, fixture } = sideWash();
    const targets = (["balayage", "vague", "croisement", "cercle"] as const).map((figure) =>
      mobileAimTarget({
        patch,
        fixture,
        frame: frameOf({ beatIndex: 3, beatPhase: 0.25 }),
        figure,
        deviceIndex: 0,
        deviceCount: 1,
      }),
    );
    const signatures = new Set(
      targets.map((point) => `${point.x.toFixed(2)}:${point.y.toFixed(2)}:${point.z.toFixed(2)}`),
    );
    expect(signatures.size).toBeGreaterThanOrEqual(3);
  });

  test("le refrain parcourt l'écran au lieu de figer les têtes", () => {
    const { patch, fixture } = sideWash();
    const targets: Array<{ x: number; y: number; z: number }> = [];
    for (let beat = 0; beat < 4; beat += 1) {
      targets.push(
        mobileAimTarget({
          patch,
          fixture,
          frame: frameOf({
            scene: { ...frameOf().scene, role: "refrain" },
            beatIndex: beat,
            beatPhase: 0.5,
            chorus: 1,
          }),
          figure: "balayage",
          deviceIndex: 0,
          deviceCount: 1,
        }),
      );
    }
    const unique = new Set(targets.map((point) => point.x.toFixed(2)));
    expect(unique.size).toBeGreaterThan(1);
    for (const point of targets) {
      expect(Math.abs(point.z - patch.screen.center.z)).toBeLessThan(0.1);
    }
  });

  test("la pose moteur reste dans la course mécanique même pour un point hors portée", () => {
    const { fixture } = sideWash(120);
    const pose = solveMobilePose(fixture, { x: -4, y: 3, z: 3 });
    const orientation = fixture.placement.orientation;

    expect(pose.panMotorDeg).toBeGreaterThanOrEqual(orientation.panZeroDeg);
    expect(pose.panMotorDeg).toBeLessThanOrEqual(orientation.panZeroDeg + orientation.panRangeDeg);
    expect(pose.tiltMotorDeg).toBeGreaterThanOrEqual(orientation.tiltZeroDeg);
    expect(pose.tiltMotorDeg).toBeLessThanOrEqual(orientation.tiltZeroDeg + orientation.tiltRangeDeg);
  });

  test("l'impact du drop alterne par sauts et reste déterministe", () => {
    const { patch, fixture } = sideWash();
    const input = (beatIndex: number, beatPhase: number) => ({
      patch,
      fixture,
      frame: frameOf({
        scene: { ...frameOf().scene, role: "drop" },
        beatIndex,
        beatPhase,
        drop: 0.8,
      }),
      figure: "balayage" as const,
      deviceIndex: 0,
      deviceCount: 1,
    });
    const first = mobileAim(input(4, 0));
    const second = mobileAim(input(5, 0));
    const repeat = mobileAim(input(4, 0));

    expect(first.target).not.toEqual(second.target);
    expect(first).toEqual(repeat);
  });

  test("deux têtes latérales croisent par des côtés opposés", () => {
    const { patch, fixture } = sideWash();
    const left = mobileAimTarget({
      patch,
      fixture,
      frame: frameOf({ beatIndex: 2, beatPhase: 0.5 }),
      figure: "croisement",
      deviceIndex: 0,
      deviceCount: 2,
      lateral: -1,
    });
    const right = mobileAimTarget({
      patch,
      fixture,
      frame: frameOf({ beatIndex: 2, beatPhase: 0.5 }),
      figure: "croisement",
      deviceIndex: 1,
      deviceCount: 2,
      lateral: 1,
    });
    expect(Math.abs(left.z - right.z)).toBeGreaterThan(1);
  });
});


describe("transitions et duo progressif", () => {
  test("le fondu de look part de la figure précédente et arrive sur la courante", () => {
    const { patch, fixture } = sideWash();
    const frame = frameOf({ beatIndex: 5, beatPhase: 0.25 });
    const previousOnly = mobileAimTarget({
      patch,
      fixture,
      frame,
      figure: "vague",
      previousFigure: "vague",
      figureMix: 0,
      deviceIndex: 0,
      deviceCount: 1,
    });
    const currentOnly = mobileAimTarget({
      patch,
      fixture,
      frame,
      figure: "balayage",
      previousFigure: "balayage",
      figureMix: 1,
      deviceIndex: 0,
      deviceCount: 1,
    });
    const start = mobileAimTarget({
      patch,
      fixture,
      frame,
      figure: "balayage",
      previousFigure: "vague",
      figureMix: 0,
      deviceIndex: 0,
      deviceCount: 1,
    });
    const end = mobileAimTarget({
      patch,
      fixture,
      frame,
      figure: "balayage",
      previousFigure: "vague",
      figureMix: 1,
      deviceIndex: 0,
      deviceCount: 1,
    });
    const middle = mobileAimTarget({
      patch,
      fixture,
      frame,
      figure: "balayage",
      previousFigure: "vague",
      figureMix: 0.5,
      deviceIndex: 0,
      deviceCount: 1,
    });

    expect(start).toEqual(previousOnly);
    expect(end).toEqual(currentOnly);
    expect(middle).not.toEqual(start);
    expect(middle).not.toEqual(end);
  });

  test("le meneur du duo passe la main progressivement sur deux temps", () => {
    expect(duoLeadWeight(0, 0)).toBe(1);
    expect(duoLeadWeight(1, 0)).toBe(0);
    expect(duoLeadWeight(0, 8)).toBe(0);
    expect(duoLeadWeight(1, 8)).toBe(1);
    expect(duoLeadWeight(0, 10)).toBe(0);
    expect(duoLeadWeight(0, 15)).toBeCloseTo(0.5, 6);
    expect(duoLeadWeight(0, 16)).toBe(1);
    // Pendant la fenêtre de passage, aucun des deux n'est à 0 ou 1 d'un coup.
    const crossed = duoLeadWeight(0, 7);
    expect(crossed).toBeGreaterThan(0);
    expect(crossed).toBeLessThan(1);
  });

  test("le répondeur du duo tient un point complémentaire pendant que le meneur danse", () => {
    const { patch, fixture } = sideWash();
    const frame = frameOf({ beatIndex: 2, beatPhase: 0.25 });
    const leader = mobileAimTarget({
      patch,
      fixture,
      frame,
      figure: "balayage",
      deviceIndex: 0,
      deviceCount: 2,
      lateral: -1,
    });
    const responder = mobileAimTarget({
      patch,
      fixture,
      frame,
      figure: "balayage",
      deviceIndex: 1,
      deviceCount: 2,
      lateral: 1,
    });
    expect(leader).not.toEqual(responder);
  });
});


describe("couche compilée et arc dans mobileAim", () => {
  function layer(overrides: Partial<CueMovementLayer> = {}): CueMovementLayer {
    return {
      active: true,
      kind: "balayage",
      primitive: "vague",
      phase: 0.3,
      weight: 1,
      direction: 0,
      leader: true,
      mirrored: false,
      team: 0,
      target: { x: 0.4, z: -0.2 },
      amplitudeScale: 1,
      cycleStretch: 1,
      cycleBeats: 4,
      ...overrides,
    };
  }

  test("la cible, la phase et l'amplitude de la couche déplacent la visée", () => {
    const { patch, fixture } = sideWash();
    const base = {
      patch,
      fixture,
      frame: frameOf({ beatIndex: 3, beatPhase: 0.25 }),
      figure: "balayage" as const,
      deviceIndex: 0,
      deviceCount: 1,
    };
    const without = mobileAim(base);
    const withLayer = mobileAim({ ...base, layer: layer() });
    expect(withLayer.target).not.toEqual(without.target);
    const shifted = mobileAim({ ...base, layer: layer({ target: { x: -0.5, z: 0.4 } }) });
    expect(shifted.target).not.toEqual(withLayer.target);
    const stretched = mobileAim({ ...base, layer: layer({ cycleStretch: 3 }) });
    expect(stretched.target).not.toEqual(withLayer.target);
  });

  test("l'arc ne déplace pas un mobile d'accent", () => {
    const { patch, fixture } = sideWash();
    fixture.role = "accent";
    const base = {
      patch,
      fixture,
      frame: frameOf({ beatIndex: 3, beatPhase: 0.25 }),
      figure: "balayage" as const,
      deviceIndex: 0,
      deviceCount: 1,
    };
    const sol = mobileAim({ ...base, arc: { excitement: 0.5, motion: 0.1, focus: "sol" } });
    const ecran = mobileAim({ ...base, arc: { excitement: 0.5, motion: 1, focus: "ecran" } });
    expect(ecran.target).toEqual(sol.target);
    expect(ecran.panMotorDeg).toBe(sol.panMotorDeg);
    expect(ecran.tiltMotorDeg).toBe(sol.tiltMotorDeg);
  });

  test("le focus et l'amplitude de l'arc changent les angles moteur", () => {
    const { patch, fixture } = sideWash();
    const base = {
      patch,
      fixture,
      frame: frameOf({ beatIndex: 3, beatPhase: 0.25 }),
      figure: "balayage" as const,
      deviceIndex: 0,
      deviceCount: 1,
      lateral: 1,
    };
    const arc = (focus: LightArc["focus"], motion: number) =>
      mobileAim({ ...base, arc: { excitement: 0.5, motion, focus } });
    const sol = arc("sol", 0.8);
    const salle = arc("salle", 0.8);
    const ecran = arc("ecran", 0.8);
    const faible = arc("salle", 0.1);
    const fort = arc("salle", 1);
    expect(sol.target).not.toEqual(salle.target);
    expect(ecran.target).not.toEqual(salle.target);
    expect(faible.target).not.toEqual(fort.target);
  });
});

describe("chorégraphie sans écran", () => {
  test("le refrain et le chorus ne visent plus de toile absent", () => {
    const { patch, fixture } = sideWash();
    patch.screenEnabled = false;
    fixture.role = "ambiance";
    for (let beat = 0; beat < 8; beat += 1) {
      for (const figure of ["balayage", "vague", "croisement", "cercle"] as const) {
        const target = mobileAimTarget({
          patch,
          fixture,
          frame: frameOf({
            scene: { ...frameOf().scene, role: "refrain" },
            beatIndex: beat,
            beatPhase: 0.5,
            chorus: 1,
          }),
          figure,
          deviceIndex: 0,
          deviceCount: 1,
        });
        expect(Math.abs(target.z - patch.screen.center.z)).toBeGreaterThan(0.2);
      }
    }
  });

  test("deux têtes sans écran gardent un point complémentaire dans la salle", () => {
    const { patch, fixture } = sideWash();
    patch.screenEnabled = false;
    const frame = frameOf({
      scene: { ...frameOf().scene, role: "refrain" },
      beatIndex: 2,
      beatPhase: 0.25,
      chorus: 1,
    });
    const leader = mobileAimTarget({
      patch,
      fixture,
      frame,
      figure: "balayage",
      deviceIndex: 0,
      deviceCount: 2,
      lateral: -1,
    });
    const responder = mobileAimTarget({
      patch,
      fixture,
      frame,
      figure: "balayage",
      deviceIndex: 1,
      deviceCount: 2,
      lateral: 1,
    });
    expect(leader).not.toEqual(responder);
    for (const target of [leader, responder]) {
      expect(Math.abs(target.z - patch.screen.center.z)).toBeGreaterThan(0.2);
    }
  });
});
