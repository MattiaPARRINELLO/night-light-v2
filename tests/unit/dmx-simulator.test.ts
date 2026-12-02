/**
 * Tests du simulateur visuel DMX (issue #151).
 *
 * La projection et le dessin sont testés sans navigateur : un faux contexte
 * enregistre les tracés, ce qui suffit à vérifier qu'un appareil éteint
 * n'émet rien et qu'un changement de pan déplace le faisceau.
 */

import { describe, expect, test } from "bun:test";

import { createEmptyPatch } from "../../src/core/dmx/patch";
import type { Fixture, Patch } from "../../src/core/dmx/types";
import {
  MAX_DISTANCE_M,
  MIN_DISTANCE_M,
  PITCH_LIMIT_DEG,
  SIMULATOR_HEIGHT,
  SIMULATOR_WIDTH,
  createSimulatorView,
  drawSimulator,
  orbitView,
  projectPoint,
  resetView,
  zoomView,
} from "../../src/dmx/simulator";

interface Fill {
  composite: string;
  fillStyle: string;
  alpha: number;
  points: { x: number; y: number }[];
}

/** Faux contexte : seuls les appels utilisés par le simulateur existent. */
function stubContext(): {
  ctx: CanvasRenderingContext2D;
  fills: Fill[];
  strokes: number;
  rects: number;
} {
  const fills: Fill[] = [];
  let path: { x: number; y: number }[] = [];
  let strokes = 0;
  let rects = 0;

  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    save() {},
    restore() {},
    fillRect() {
      rects += 1;
    },
    beginPath() {
      path = [];
    },
    moveTo(x: number, y: number) {
      path.push({ x, y });
    },
    lineTo(x: number, y: number) {
      path.push({ x, y });
    },
    closePath() {},
    fill() {
      fills.push({
        composite: ctx.globalCompositeOperation,
        fillStyle: ctx.fillStyle,
        alpha: ctx.globalAlpha,
        points: [...path],
      });
    },
    stroke() {
      strokes += 1;
    },
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    fills,
    get strokes() {
      return strokes;
    },
    get rects() {
      return rects;
    },
  };
}

function mobileFixture(): Fixture {
  return {
    id: "lyre",
    name: "Lyre",
    category: "lyre",
    channels: [
      { address: 1, fn: "pan" },
      { address: 2, fn: "tilt" },
      { address: 3, fn: "dimmer" },
      { address: 4, fn: "rouge" },
      { address: 5, fn: "vert" },
      { address: 6, fn: "bleu" },
    ],
    placement: {
      position: { x: 0, y: 3, z: 0 },
      orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 360, tiltRangeDeg: 180 },
      invert: { pan: false, tilt: false },
    },
  };
}

function patchWith(fixture: Fixture): Patch {
  const patch = createEmptyPatch();
  patch.fixtures.push(fixture);
  return patch;
}

function universeWith(pan: number, dimmer: number): Uint8Array {
  const universe = new Uint8Array(512);
  universe[0] = pan;
  universe[1] = 64;
  universe[2] = dimmer;
  universe[3] = 255;
  return universe;
}

describe("projection", () => {
  test("un point derrière la caméra ne se projette pas", () => {
    const patch = createEmptyPatch();
    const view = createSimulatorView();

    const projected = projectPoint({ x: 0, y: 2, z: 50 }, patch.room, view, 800, 450);

    expect(projected).toBeNull();
  });

  test("le centre de la salle tombe au centre de la toile", () => {
    const patch = createEmptyPatch();
    const view = createSimulatorView();

    const projected = projectPoint(
      { x: 0, y: patch.room.height / 2, z: 0 },
      patch.room,
      view,
      SIMULATOR_WIDTH,
      SIMULATOR_HEIGHT,
    );

    expect(projected).not.toBeNull();
    expect(projected?.x).toBeCloseTo(SIMULATOR_WIDTH / 2, 6);
    expect(projected?.y).toBeCloseTo(SIMULATOR_HEIGHT / 2, 6);
    expect(projected?.depth).toBeGreaterThan(0);
  });

  test("la projection tient dans la toile pour une salle par défaut", () => {
    const patch = createEmptyPatch();
    const view = createSimulatorView();

    for (const x of [-5, 5]) {
      for (const y of [0, 4]) {
        for (const z of [-4, 4]) {
          const projected = projectPoint(
            { x, y, z },
            patch.room,
            view,
            SIMULATOR_WIDTH,
            SIMULATOR_HEIGHT,
          );
          expect(projected).not.toBeNull();
          expect(projected?.x).toBeGreaterThan(0);
          expect(projected?.x).toBeLessThan(SIMULATOR_WIDTH);
          expect(projected?.y).toBeGreaterThan(0);
          expect(projected?.y).toBeLessThan(SIMULATOR_HEIGHT);
        }
      }
    }
  });
});

describe("caméra", () => {
  test("glisser vers la droite fait suivre la scène au curseur", () => {
    const view = createSimulatorView();

    const moved = orbitView(view, 40, 0);

    // Le yaw décroît quand le curseur va à droite : la scène tourne alors dans
    // le même sens que le geste, comme si on la tenait à la main.
    expect(moved.yawDeg).toBeLessThan(view.yawDeg);
    expect(moved.pitchDeg).toBe(view.pitchDeg);
    expect(moved.distance).toBe(view.distance);
  });

  test("glisser vers le bas bascule la vue vers le dessus de la salle", () => {
    const view = createSimulatorView();

    const moved = orbitView(view, 0, 40);

    expect(moved.pitchDeg).toBeGreaterThan(view.pitchDeg);
    expect(moved.yawDeg).toBe(view.yawDeg);
    expect(moved.distance).toBe(view.distance);
  });

  test("le pitch reste borné pour ne jamais retourner la caméra", () => {
    const view = createSimulatorView();

    const up = orbitView(view, 0, 10_000);
    const down = orbitView(view, 0, -10_000);

    expect(up.pitchDeg).toBe(PITCH_LIMIT_DEG);
    expect(down.pitchDeg).toBe(-PITCH_LIMIT_DEG);
  });

  test("le yaw revient dans [-180, 180] après un long glissement", () => {
    const view = createSimulatorView();

    const moved = orbitView(view, 4_000, 0);

    expect(moved.yawDeg).toBeGreaterThanOrEqual(-180);
    expect(moved.yawDeg).toBeLessThanOrEqual(180);
  });

  test("la molette avant rapproche et la molette arrière éloigne", () => {
    const view = createSimulatorView();

    expect(zoomView(view, -100).distance).toBeLessThan(view.distance);
    expect(zoomView(view, 100).distance).toBeGreaterThan(view.distance);
    expect(zoomView(view, -100).yawDeg).toBe(view.yawDeg);
    expect(zoomView(view, -100).pitchDeg).toBe(view.pitchDeg);
  });

  test("la distance reste dans les bornes, quel que soit le nombre de crans", () => {
    let close = createSimulatorView();
    let far = createSimulatorView();
    for (let index = 0; index < 100; index += 1) {
      close = zoomView(close, -500);
      far = zoomView(far, 500);
    }

    expect(close.distance).toBe(MIN_DISTANCE_M);
    expect(far.distance).toBe(MAX_DISTANCE_M);
  });

  test("réinitialiser restaure exactement la vue par défaut", () => {
    const moved = { yawDeg: -120, pitchDeg: 60, distance: 70 };

    expect(resetView(moved)).toEqual(createSimulatorView());
  });

  test("les fonctions de caméra ne modifient jamais la vue reçue", () => {
    const view = createSimulatorView();
    const snapshot = { ...view };

    orbitView(view, 120, -80);
    zoomView(view, -300);
    resetView(view);

    expect(view).toEqual(snapshot);
  });
});

describe("dessin", () => {
  test("un patch vide ne lève pas et laisse la salle dessinée", () => {
    const stub = stubContext();

    expect(() =>
      drawSimulator(
        stub.ctx,
        createEmptyPatch(),
        new Uint8Array(512),
        createSimulatorView(),
        SIMULATOR_WIDTH,
        SIMULATOR_HEIGHT,
      ),
    ).not.toThrow();

    // Sans appareil, seules les arêtes sont tracées : aucun faisceau rempli.
    expect(stub.fills).toHaveLength(0);
    expect(stub.strokes).toBe(12);
  });

  test("un appareil à dimmer nul n'affiche aucun faisceau", () => {
    const { ctx, fills } = stubContext();

    drawSimulator(
      ctx,
      patchWith(mobileFixture()),
      universeWith(0, 0),
      createSimulatorView(),
      SIMULATOR_WIDTH,
      SIMULATOR_HEIGHT,
    );

    expect(fills.filter((fill) => fill.composite === "lighter")).toHaveLength(0);
  });

  test("un appareil sans dimmer n'est pas dessiné", () => {
    const stub = stubContext();
    const fixture = mobileFixture();
    fixture.channels = fixture.channels.filter((channel) => channel.fn !== "dimmer");

    drawSimulator(
      stub.ctx,
      patchWith(fixture),
      universeWith(0, 255),
      createSimulatorView(),
      SIMULATOR_WIDTH,
      SIMULATOR_HEIGHT,
    );

    // Seul le fond est rempli : ni corps, ni faisceau pour cet appareil.
    expect(stub.rects).toBe(1);
    expect(stub.fills.filter((fill) => fill.composite === "lighter")).toHaveLength(0);
  });

  test("un appareil allumé dessine un faisceau additif", () => {
    const { ctx, fills } = stubContext();

    drawSimulator(
      ctx,
      patchWith(mobileFixture()),
      universeWith(0, 255),
      createSimulatorView(),
      SIMULATOR_WIDTH,
      SIMULATOR_HEIGHT,
    );

    const beams = fills.filter((fill) => fill.composite === "lighter");
    expect(beams).toHaveLength(1);
    expect(beams[0]?.alpha).toBeCloseTo(0.6, 6);
    expect(beams[0]?.fillStyle).toBe("rgb(255, 0, 0)");
    expect(beams[0]?.points).toHaveLength(3);
  });

  test("tourner le pan déplace le faisceau à l'écran", () => {
    const patch = patchWith(mobileFixture());
    const view = createSimulatorView();

    const first = stubContext();
    drawSimulator(first.ctx, patch, universeWith(0, 255), view, SIMULATOR_WIDTH, SIMULATOR_HEIGHT);

    const second = stubContext();
    drawSimulator(
      second.ctx,
      patch,
      universeWith(160, 255),
      view,
      SIMULATOR_WIDTH,
      SIMULATOR_HEIGHT,
    );

    const firstBeam = first.fills.find((fill) => fill.composite === "lighter");
    const secondBeam = second.fills.find((fill) => fill.composite === "lighter");
    expect(firstBeam).toBeDefined();
    expect(secondBeam).toBeDefined();
    expect(firstBeam?.points).not.toEqual(secondBeam?.points);
  });
});
