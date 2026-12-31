/**
 * Tests du simulateur visuel DMX (issue #151).
 *
 * La projection et le dessin sont testés sans navigateur : un faux contexte
 * enregistre les tracés, ce qui suffit à vérifier qu'un appareil éteint
 * n'émet rien et qu'un changement de pan déplace le faisceau.
 */

import { describe, expect, test } from "bun:test";

import { createEmptyPatch } from "../../src/core/dmx/patch";
import {
  defaultScreen,
  projectScreenQuad,
  screenCorners,
} from "../../src/core/dmx/screen";
import type { Fixture, Patch, ZoneCircle } from "../../src/core/dmx/types";
import {
  MAX_DISTANCE_M,
  MIN_DISTANCE_M,
  PITCH_LIMIT_DEG,
  SIMULATOR_HEIGHT,
  SIMULATOR_WIDTH,
  ZONE_HANDLE_RADIUS_PX,
  createSimulatorView,
  drawSimulator,
  groundDragDelta,
  moveZoneCenter,
  orbitView,
  projectPoint,
  resetView,
  zoneHandleAt,
  zoomView,
} from "../../src/dmx/simulator";

interface Fill {
  composite: string;
  fillStyle: unknown;
  alpha: number;
  points: { x: number; y: number }[];
}

interface FakeGradient {
  kind: "linear" | "radial";
  stops: { offset: number; color: string }[];
}

/** Faux contexte : seuls les appels utilisés par le simulateur existent. */
function stubContext(): {
  ctx: CanvasRenderingContext2D;
  fills: Fill[];
  strokes: number;
  rects: number;
  clips: number;
  transforms: number;
  images: number;
  gradients: FakeGradient[];
} {
  const fills: Fill[] = [];
  const gradients: FakeGradient[] = [];
  let path: { x: number; y: number }[] = [];
  let strokes = 0;
  let rects = 0;
  let clips = 0;
  let transforms = 0;
  let images = 0;

  const makeGradient = (kind: FakeGradient["kind"]): FakeGradient => {
    const gradient: FakeGradient = {
      kind,
      stops: [],
    };
    return gradient;
  };

  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    font: "",
    textAlign: "start",
    textBaseline: "alphabetic",
    save() {},
    restore() {},
    fillText() {},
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
    arc() {},
    createLinearGradient() {
      const gradient = makeGradient("linear");
      gradients.push(gradient);
      // Les arrêts restent lisibles depuis `fillStyle` : c'est là que le
      // simulateur encode l'opacité réelle d'un faisceau, pas dans globalAlpha.
      return {
        stops: gradient.stops,
        addColorStop(offset: number, color: string) {
          gradient.stops.push({ offset, color });
        },
      };
    },
    createRadialGradient() {
      const gradient = makeGradient("radial");
      gradients.push(gradient);
      return {
        stops: gradient.stops,
        addColorStop(offset: number, color: string) {
          gradient.stops.push({ offset, color });
        },
      };
    },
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
    clip() {
      clips += 1;
    },
    transform() {
      transforms += 1;
    },
    drawImage() {
      images += 1;
    },
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    fills,
    gradients,
    get strokes() {
      return strokes;
    },
    get rects() {
      return rects;
    },
    get clips() {
      return clips;
    },
    get transforms() {
      return transforms;
    },
    get images() {
      return images;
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

    // Sans appareil, aucun faisceau : la salle, l'écran neutre, la zone utile
    // et le mini-plan (cadre + salle) restent tracés.
    expect(stub.fills).toHaveLength(3);
    expect(stub.strokes).toBe(16);
  });

  test("dessine la zone morte quand elle existe", () => {
    const patch = createEmptyPatch();
    patch.zone.dead = { center: { x: 0, z: 1 }, radius: 0.8 };

    const withDead = stubContext();
    drawSimulator(
      withDead.ctx,
      patch,
      new Uint8Array(512),
      createSimulatorView(),
      SIMULATOR_WIDTH,
      SIMULATOR_HEIGHT,
    );

    // Un cercle et un marqueur de plus que sans zone morte.
    expect(withDead.strokes).toBe(17);
    expect(withDead.fills).toHaveLength(5);
  });

  test("un appareil fixe suit le centre de la zone utile", () => {
    const patch = createEmptyPatch();
    patch.fixtures.push({
      id: "fixe",
      name: "Fixe",
      category: "wash-fixe",
      channels: [
        { address: 1, fn: "dimmer" },
        { address: 2, fn: "blanc" },
      ],
      placement: {
        position: { x: 0, y: 3, z: -4 },
        orientation: { panZeroDeg: 0, tiltZeroDeg: 0, panRangeDeg: 180, tiltRangeDeg: 180 },
        invert: { pan: false, tilt: false },
      },
    });

    const lit = new Uint8Array(512);
    lit[0] = 255;

    const centered = stubContext();
    drawSimulator(
      centered.ctx,
      patch,
      lit,
      createSimulatorView(),
      SIMULATOR_WIDTH,
      SIMULATOR_HEIGHT,
    );

    patch.zone.area.center = { x: 2, z: 0.5 };
    const moved = stubContext();
    drawSimulator(
      moved.ctx,
      patch,
      lit,
      createSimulatorView(),
      SIMULATOR_WIDTH,
      SIMULATOR_HEIGHT,
    );

    const first = centered.fills.find((fill) => fill.composite === "lighter");
    const second = moved.fills.find((fill) => fill.composite === "lighter");
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(first?.points).not.toEqual(second?.points);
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

  test("un appareil sans aucun canal lumineux n'est pas dessiné", () => {
    const stub = stubContext();
    const fixture = mobileFixture();
    fixture.channels = fixture.channels.filter(
      (channel) => channel.fn !== "dimmer" && !["rouge", "vert", "bleu"].includes(channel.fn),
    );

    drawSimulator(
      stub.ctx,
      patchWith(fixture),
      universeWith(0, 255),
      createSimulatorView(),
      SIMULATOR_WIDTH,
      SIMULATOR_HEIGHT,
    );

    // Seul le fond et le panneau du mini-plan sont remplis : ni corps, ni faisceau.
    expect(stub.rects).toBe(2);
    expect(stub.fills.filter((fill) => fill.composite === "lighter")).toHaveLength(0);
  });

  test("un niveau partiel ne réduit pas deux fois l'opacité du faisceau", () => {
    const fixture = mobileFixture();
    fixture.channels = fixture.channels.filter((channel) => channel.fn !== "dimmer");

    // L'opacité d'un faisceau vit dans le premier arrêt du dégradé, pas dans
    // globalAlpha qui reste à 1 : c'est ce dégradé qu'il faut comparer.
    const apexStops = (stub: ReturnType<typeof stubContext>) =>
      stub.fills
        .filter((fill) => fill.composite === "lighter")
        .map((fill) => {
          const gradient = fill.fillStyle as { stops?: { color: string }[] };
          const color = gradient.stops?.[0]?.color ?? "";
          const match = /rgba\((\d+), (\d+), (\d+), ([\d.]+)\)/.exec(color);
          return match === null
            ? null
            : { r: Number(match[1]), alpha: Number(match[4]) };
        })
        .filter((stop) => stop !== null);

    const drawAt = (level: number) => {
      const stub = stubContext();
      const universe = universeWith(0, 0);
      universe[3] = level; // adresse 4, rouge
      drawSimulator(
        stub.ctx,
        patchWith(fixture),
        universe,
        createSimulatorView(),
        SIMULATOR_WIDTH,
        SIMULATOR_HEIGHT,
      );
      return apexStops(stub);
    };

    const partial = drawAt(128);
    const full = drawAt(255);

    // La couleur porte le niveau : seule la teinte change, pas l'opacité.
    expect(partial.length).toBeGreaterThan(0);
    expect(partial.map((stop) => stop?.alpha)).toEqual(full.map((stop) => stop?.alpha));
    expect(partial[0]?.r).toBe(128);
    expect(full[0]?.r).toBe(255);
  });

  test("un appareil sans dimmer mais coloré dessine son faisceau", () => {
    const stub = stubContext();
    const fixture = mobileFixture();
    // Un PAR RGBW quatre canaux n'a pas de master dimmer : sa couleur éclaire.
    fixture.channels = fixture.channels.filter((channel) => channel.fn !== "dimmer");

    drawSimulator(
      stub.ctx,
      patchWith(fixture),
      universeWith(0, 0),
      createSimulatorView(),
      SIMULATOR_WIDTH,
      SIMULATOR_HEIGHT,
    );

    expect(stub.fills.filter((fill) => fill.composite === "lighter").length).toBeGreaterThan(0);
  });

  test("un appareil allumé dessine un faisceau additif", () => {
    const { ctx, fills, gradients } = stubContext();

    drawSimulator(
      ctx,
      patchWith(mobileFixture()),
      universeWith(0, 255),
      createSimulatorView(),
      SIMULATOR_WIDTH,
      SIMULATOR_HEIGHT,
    );

    const beams = fills.filter((fill) => fill.composite === "lighter");
    expect(beams.length).toBeGreaterThan(0);
    // Le volume se compose de couches dégradées : une nappe, un corps, un cœur
    // et la tache d'impact, toutes additives.
    expect(gradients.length).toBeGreaterThan(0);
    const colors = gradients.flatMap((gradient) => gradient.stops.map((stop) => stop.color));
    expect(colors.some((color) => color.startsWith("rgba(255, 0, 0"))).toBe(true);
  });

  test("un faisceau seul ne sature pas son canal à dimmer plein", () => {
    const { ctx, gradients } = stubContext();

    drawSimulator(
      ctx,
      patchWith(mobileFixture()),
      universeWith(0, 255),
      createSimulatorView(),
      SIMULATOR_WIDTH,
      SIMULATOR_HEIGHT,
    );

    // Nappe, corps et cœur se cumulent en additif : si leur somme atteint 1,
    // un seul appareil paraît déjà blanc et tout croisement blanchit d'un coup.
    const coneAlphas = gradients
      .filter((gradient) => gradient.kind === "linear")
      .map((gradient) => alphaOf(gradient.stops[0]?.color ?? ""));
    const total = coneAlphas.reduce((sum, alpha) => sum + alpha, 0);
    expect(total).toBeGreaterThan(0);
    expect(total).toBeLessThan(1);
  });

  test("un cran de roue sans saturation éclaire en blanc", () => {
    const { ctx, gradients } = stubContext();
    const fixture = mobileFixture();
    fixture.channels = [
      { address: 1, fn: "pan" },
      { address: 2, fn: "tilt" },
      { address: 3, fn: "dimmer" },
      { address: 4, fn: "couleur" },
    ];
    fixture.colorWheel = [{ slot: 0, hue: 0, saturation: 0 }];
    const universe = new Uint8Array(512);
    universe[1] = 90; // tilt vers le centre
    universe[2] = 255;
    universe[3] = 0;

    drawSimulator(
      ctx,
      patchWith(fixture),
      universe,
      createSimulatorView(),
      SIMULATOR_WIDTH,
      SIMULATOR_HEIGHT,
    );

    const colors = gradients.flatMap((gradient) => gradient.stops.map((stop) => stop.color));
    expect(colors.some((color) => color.startsWith("rgba(255, 255, 255"))).toBe(true);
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

describe("écran de projection", () => {
  test("par défaut, l'écran est centré sur le mur du fond", () => {
    const room = createEmptyPatch().room;
    const screen = defaultScreen(room);

    expect(screen.center.x).toBe(0);
    expect(screen.center.y).toBeCloseTo(room.height / 2, 6);
    expect(screen.center.z).toBeCloseTo(-room.depth / 2, 1);
    expect(screen.width / screen.height).toBeCloseTo(16 / 9, 6);
    expect(screen.yawDeg).toBe(0);
  });

  test("l'écran tient entier dans la salle", () => {
    const room = createEmptyPatch().room;
    const corners = screenCorners(defaultScreen(room));

    for (const corner of Object.values(corners)) {
      expect(corner.x).toBeGreaterThanOrEqual(-room.width / 2);
      expect(corner.x).toBeLessThanOrEqual(room.width / 2);
      expect(corner.y).toBeGreaterThanOrEqual(0);
      expect(corner.y).toBeLessThanOrEqual(room.height);
    }
  });

  test("les quatre coins se projettent en un quadrilatère face à la caméra", () => {
    const patch = createEmptyPatch();
    const screen = defaultScreen(patch.room);

    const quad = projectScreenQuad(
      screen,
      patch.room,
      createSimulatorView(),
      SIMULATOR_WIDTH,
      SIMULATOR_HEIGHT,
    );

    expect(quad).not.toBeNull();
    if (quad === null) return;
    // La gauche reste à gauche et le haut au-dessus du bas : pas de miroir.
    expect(quad.topLeft.x).toBeLessThan(quad.topRight.x);
    expect(quad.bottomLeft.x).toBeLessThan(quad.bottomRight.x);
    expect(quad.topLeft.y).toBeLessThan(quad.bottomLeft.y);
    expect(quad.topRight.y).toBeLessThan(quad.bottomRight.y);
  });

  test("sans show, l'écran reste une surface neutre", () => {
    const stub = stubContext();

    drawSimulator(
      stub.ctx,
      createEmptyPatch(),
      new Uint8Array(512),
      createSimulatorView(),
      SIMULATOR_WIDTH,
      SIMULATOR_HEIGHT,
    );

    expect(stub.images).toBe(0);
    expect(stub.clips).toBe(0);
  });

  test("le show est plaqué sur l'écran en deux triangles", () => {
    const stub = stubContext();
    const source = { width: 1920, height: 1080 } as unknown as CanvasImageSource;

    drawSimulator(
      stub.ctx,
      createEmptyPatch(),
      new Uint8Array(512),
      createSimulatorView(),
      SIMULATOR_WIDTH,
      SIMULATOR_HEIGHT,
      { screenSource: source },
    );

    expect(stub.images).toBe(2);
    expect(stub.clips).toBe(2);
    expect(stub.transforms).toBe(2);
  });
});

/** Opacité d'une couleur `rgba(...)`, lue dans la chaîne produite par le rendu. */
function alphaOf(color: string): number {
  const match = /rgba\([^)]*,\s*([\d.]+)\)$/.exec(color.trim());
  return match === null ? 0 : Number(match[1]);
}

/** Coordonnées écran du centre d'un cercle au sol. */
function screenOf(
  circle: ZoneCircle,
  patch: Patch,
  view = createSimulatorView(),
): { x: number; y: number } {
  const projected = projectPoint(
    { x: circle.center.x, y: 0, z: circle.center.z },
    patch.room,
    view,
    SIMULATOR_WIDTH,
    SIMULATOR_HEIGHT,
  );
  if (projected === null) throw new Error("centre de zone derrière la caméra");
  return { x: projected.x, y: projected.y };
}

describe("zone au sol : saisie", () => {
  test("le centre de la zone utile se prend sous le curseur", () => {
    const patch = createEmptyPatch();
    const screen = screenOf(patch.zone.area, patch);

    expect(
      zoneHandleAt(screen.x, screen.y, patch, createSimulatorView(), SIMULATOR_WIDTH, SIMULATOR_HEIGHT),
    ).toBe("area");
  });

  test("loin des marqueurs, le geste reste une orbite", () => {
    const patch = createEmptyPatch();
    const screen = screenOf(patch.zone.area, patch);

    expect(
      zoneHandleAt(
        screen.x + ZONE_HANDLE_RADIUS_PX + 2,
        screen.y,
        patch,
        createSimulatorView(),
        SIMULATOR_WIDTH,
        SIMULATOR_HEIGHT,
      ),
    ).toBeNull();
  });

  test("le centre de la zone morte se prend aussi", () => {
    const patch = createEmptyPatch();
    patch.zone.dead = { center: { x: 2, z: 0 }, radius: 0.8 };
    const screen = screenOf(patch.zone.dead, patch);

    expect(
      zoneHandleAt(screen.x, screen.y, patch, createSimulatorView(), SIMULATOR_WIDTH, SIMULATOR_HEIGHT),
    ).toBe("dead");
  });

  test("deux centres superposés donnent la zone utile", () => {
    const patch = createEmptyPatch();
    patch.zone.dead = { center: { x: 0, z: 0 }, radius: 0.5 };
    const screen = screenOf(patch.zone.area, patch);

    expect(
      zoneHandleAt(screen.x, screen.y, patch, createSimulatorView(), SIMULATOR_WIDTH, SIMULATOR_HEIGHT),
    ).toBe("area");
  });
});

describe("zone au sol : déplacement", () => {
  test("le déplacement écran se convertit en déplacement au sol", () => {
    const patch = createEmptyPatch();
    const center = { x: 0.5, z: -0.5 };
    const origin = screenOf({ center, radius: 1 }, patch);
    const shifted = screenOf({ center: { x: center.x + 0.5, z: center.z + 0.3 }, radius: 1 }, patch);

    const delta = groundDragDelta(
      center,
      shifted.x - origin.x,
      shifted.y - origin.y,
      patch,
      createSimulatorView(),
      SIMULATOR_WIDTH,
      SIMULATOR_HEIGHT,
    );

    expect(delta).not.toBeNull();
    expect(delta?.x).toBeCloseTo(0.5, 1);
    expect(delta?.z).toBeCloseTo(0.3, 1);
  });

  test("déplacer la zone utile ne touche pas à la zone morte", () => {
    const zone = {
      area: { center: { x: 0, z: 0 }, radius: 2 },
      dead: { center: { x: 1, z: 0 }, radius: 0.5 },
      height: 1.5,
    };

    const moved = moveZoneCenter(zone, "area", 0.4, -0.2, { width: 10, depth: 8, height: 4, trussHeight: 3.5 });

    expect(moved.area.center).toEqual({ x: 0.4, z: -0.2 });
    expect(moved.dead).toEqual(zone.dead);
  });

  test("le centre reste dans la salle avec son rayon entier", () => {
    const zone = {
      area: { center: { x: 0, z: 0 }, radius: 2 },
      dead: null,
      height: 1.5,
    };

    const moved = moveZoneCenter(zone, "area", 100, 100, { width: 10, depth: 8, height: 4, trussHeight: 3.5 });

    expect(moved.area.center).toEqual({ x: 3, z: 2 });
  });

  test("sans zone morte, déplacer la zone morte ne change rien", () => {
    const zone = {
      area: { center: { x: 0, z: 0 }, radius: 2 },
      dead: null,
      height: 1.5,
    };

    expect(moveZoneCenter(zone, "dead", 1, 1, { width: 10, depth: 8, height: 4, trussHeight: 3.5 })).toEqual(zone);
  });
});
