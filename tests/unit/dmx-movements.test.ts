/**
 * Tests de la planification cinématique des mouvements DMX.
 *
 * Une figure de wash est une sinusoïde dans la zone. Ces tests vérifient qu'elle
 * est pliée à ce que la mécanique peut tenir : amplitude réduite, période
 * étirée sur un multiple du temps, jamais de butée. Aucun cas ne dépend de
 * l'horloge ni du hasard du système.
 */

import { describe, expect, test } from "bun:test";

import {
  CALM_MOVEMENTS,
  MOVEMENT_KINDS,
  movementFor,
  movementForRole,
  movementPoint,
  planMovement,
  planSwing,
  ROLE_MOVEMENTS,
  type MovementInput,
  type MovementLimits,
} from "../../src/core/dmx/movements";
import type { SceneRole } from "../../src/core/show";
import { TUNING } from "../../src/core/dmx/tuning";
import type { AimZone, ZoneCircle } from "../../src/core/dmx/types";
import { defaultZone } from "../../src/core/dmx/zone";

const ROOM = { width: 10, depth: 8, height: 4, trussHeight: 3.5 };
const ZONE = defaultZone(ROOM);

function input(overrides: Partial<MovementInput> = {}): MovementInput {
  return {
    deviceIndex: 0,
    deviceCount: 1,
    beatIndex: 0,
    beatPhase: 0,
    energy: 0.8,
    build: 0,
    drop: 0,
    ...overrides,
  };
}

function limits(overrides: Partial<MovementLimits> = {}): MovementLimits {
  return {
    distanceM: 5,
    verticalM: 1.5,
    panSpanDeg: 360,
    tiltSpanDeg: 180,
    panMaxSpeedDegPerSec: 180,
    tiltMaxSpeedDegPerSec: 120,
    beatPeriodSec: 0.5,
    ...overrides,
  };
}

function distance(circle: ZoneCircle, x: number, z: number): number {
  return Math.hypot(x - circle.center.x, z - circle.center.z);
}

describe("planSwing", () => {
  test("laisse passer une figure déjà dans les limites", () => {
    expect(planSwing(20, 2, 180)).toEqual({ amplitudeScale: 1, cycleStretch: 1 });
  });

  test("réduit l'amplitude avant de ralentir la figure", () => {
    // 60° sur 1 s demandent 377°/s de pointe : à 150°/s il ne reste que 40 %,
    // encore lisible, donc la période ne bouge pas.
    const plan = planSwing(60, 1, 150);

    expect(plan.cycleStretch).toBe(1);
    expect(plan.amplitudeScale).toBeCloseTo((150 * 1) / (2 * Math.PI * 60), 6);
    expect(60 * plan.amplitudeScale * 2 * Math.PI).toBeLessThanOrEqual(150 + 1e-9);
  });

  test("étire la période quand réduire rendrait la figure illisible", () => {
    // 20° sur un demi-temps à 30°/s : à amplitude pleine la pointe dépasse.
    const plan = planSwing(20, 0.5, 30);

    expect(plan.cycleStretch).toBe(3);
    expect(Number.isInteger(plan.cycleStretch)).toBe(true);
    expect(plan.amplitudeScale).toBeGreaterThanOrEqual(
      TUNING.movementMinAmplitudeRatio - 1e-9,
    );

    const peak = (20 * plan.amplitudeScale * 2 * Math.PI) / (0.5 * plan.cycleStretch);
    expect(peak).toBeLessThanOrEqual(30 + 1e-9);
  });

  test("ne dépasse jamais la borne d'étirement", () => {
    const plan = planSwing(80, 0.5, 5);

    expect(plan.cycleStretch).toBe(TUNING.movementMaxCycleStretch);
    expect(plan.amplitudeScale).toBeGreaterThan(0);
    expect(plan.amplitudeScale).toBeLessThan(1);
  });

  test("borne l'amplitude à la course mécanique disponible", () => {
    // Demi-course de 20° pour une figure qui en demande 60°.
    const plan = planSwing(60, 2, 200, 40);

    expect(plan.amplitudeScale).toBeCloseTo(20 / 60, 6);
  });

  test("une course nulle immobilise la figure au lieu de la coller en butée", () => {
    expect(planSwing(30, 2, 180, 0).amplitudeScale).toBe(0);
  });

  test("sans vitesse ou sans période, la figure s'arrête", () => {
    expect(planSwing(30, 2, 0).amplitudeScale).toBe(0);
    expect(planSwing(30, 0, 180).amplitudeScale).toBe(0);
  });

  test("deux appels identiques donnent le même plan", () => {
    const plan = planSwing(20, 0.5, 30);

    expect(planSwing(20, 0.5, 30)).toEqual(plan);
  });
});

describe("planMovement", () => {
  test("plie une tête rapide sans la figer", () => {
    const plan = planMovement(
      ZONE,
      input({ beatIndex: 5, beatPhase: 0.3 }),
      limits({ distanceM: 2, panMaxSpeedDegPerSec: 20, tiltMaxSpeedDegPerSec: 20, beatPeriodSec: 0.25 }),
    );

    expect(plan.amplitudeScale).toBeGreaterThan(0);
    expect(plan.amplitudeScale).toBeLessThan(1);
    expect(Number.isInteger(plan.cycleStretch)).toBe(true);
    expect(plan.cycleStretch).toBeGreaterThanOrEqual(1);
  });

  test("un temps plus lent laisse plus d'amplitude", () => {
    const move = input({ beatIndex: 7, beatPhase: 0.2 });
    const slow = planMovement(
      ZONE,
      move,
      limits({ distanceM: 2, panMaxSpeedDegPerSec: 40, tiltMaxSpeedDegPerSec: 40, beatPeriodSec: 1 }),
    );
    const fast = planMovement(
      ZONE,
      move,
      limits({ distanceM: 2, panMaxSpeedDegPerSec: 40, tiltMaxSpeedDegPerSec: 40, beatPeriodSec: 0.25 }),
    );

    expect(fast.amplitudeScale).toBeLessThanOrEqual(slow.amplitudeScale);
  });

  test("le parcours planifié reste dans la zone utile", () => {
    const bounds = limits({
      distanceM: 2,
      panMaxSpeedDegPerSec: 15,
      tiltMaxSpeedDegPerSec: 15,
      beatPeriodSec: 0.25,
    });

    for (let beatIndex = 0; beatIndex < 16; beatIndex += 1) {
      for (const beatPhase of [0, 0.25, 0.5, 0.75]) {
        const move = input({ beatIndex, beatPhase });
        const plan = planMovement(ZONE, move, bounds);
        const point = movementPoint(ZONE, { ...move, ...plan });

        expect(distance(ZONE.area, point.x, point.z)).toBeLessThanOrEqual(
          ZONE.area.radius + 1e-9,
        );
      }
    }
  });

  test("la réduction planifiée resserre vraiment le parcours", () => {
    const bounds = limits({
      distanceM: 2,
      panMaxSpeedDegPerSec: 20,
      tiltMaxSpeedDegPerSec: 20,
      beatPeriodSec: 0.25,
    });
    const spread = (amplitudeScale: number): number => {
      let maximum = 0;
      for (let beatPhase = 0; beatPhase <= 4; beatPhase += 0.125) {
        const point = movementPoint(
          ZONE,
          input({ beatIndex: 3, beatPhase, amplitudeScale }),
        );
        maximum = Math.max(maximum, distance(ZONE.area, point.x, point.z));
      }
      return maximum;
    };

    const plan = planMovement(ZONE, input({ beatIndex: 3 }), bounds);
    expect(spread(plan.amplitudeScale)).toBeLessThan(spread(1));
  });

  test("deux appels identiques donnent le même plan", () => {
    const move = input({ beatIndex: 9, beatPhase: 0.4 });
    const bounds = limits({ distanceM: 3 });

    expect(planMovement(ZONE, move, bounds)).toEqual(planMovement(ZONE, move, bounds));
  });
});

describe("movementPoint avec planification", () => {
  test("une amplitude nulle ramène la figure au centre de la zone", () => {
    const zone: AimZone = { area: { center: { x: 0, z: 0 }, radius: 2.4 }, dead: null, height: 1.5 };
    const point = movementPoint(zone, input({ beatIndex: 4, amplitudeScale: 0 }));

    expect(point.x).toBeCloseTo(0, 6);
    expect(point.z).toBeCloseTo(0, 6);
  });

  test("un étirement de période retrouve la même position après le multiple", () => {
    const first = movementPoint(ZONE, input({ beatIndex: 0, cycleStretch: 2 }));
    const same = movementPoint(ZONE, input({ beatIndex: 8, cycleStretch: 2 }));
    const half = movementPoint(ZONE, input({ beatIndex: 4, cycleStretch: 2 }));

    expect(same.x).toBeCloseTo(first.x, 9);
    expect(same.z).toBeCloseTo(first.z, 9);
    expect(Math.hypot(half.x - first.x, half.z - first.z)).toBeGreaterThan(0.01);
  });
});

describe("positions spatiales réelles", () => {
  test("la vague et le croisement lisent la position latérale quand elle est fournie", () => {
    const nearCenter = input({
      deviceIndex: 0,
      deviceCount: 2,
      lateral: -0.2,
      beatIndex: 2,
      beatPhase: 0.5,
      figure: "vague",
    });
    const atEdge = input({
      deviceIndex: 0,
      deviceCount: 2,
      lateral: -1,
      beatIndex: 2,
      beatPhase: 0.5,
      figure: "vague",
    });

    expect(movementPoint(ZONE, nearCenter)).not.toEqual(movementPoint(ZONE, atEdge));
  });

  test("un appareil seul ignore sa position latérale", () => {
    const base = input({ deviceIndex: 0, deviceCount: 1, beatIndex: 3, beatPhase: 0.25 });
    const left = { ...base, lateral: -1 };
    const right = { ...base, lateral: 1 };

    expect(movementPoint(ZONE, base)).toEqual(movementPoint(ZONE, left));
    expect(movementPoint(ZONE, base)).toEqual(movementPoint(ZONE, right));
  });
});

describe("figure imposée par le look", () => {
  test("une figure explicite remplace le tirage de phrase", () => {
    const cercle = movementPoint(ZONE, input({ beatIndex: 5, beatPhase: 0.25, figure: "cercle" }));
    const balayage = movementPoint(
      ZONE,
      input({ beatIndex: 5, beatPhase: 0.25, figure: "balayage" }),
    );

    expect(cercle).not.toEqual(balayage);
  });

  test("la figure naturelle reste le comportement par défaut", () => {
    let beatIndex = 0;
    while (movementFor(beatIndex, 0, 0) !== "cercle") beatIndex += 1;

    const naturel = movementPoint(ZONE, input({ beatIndex, beatPhase: 0.3 }));
    const impose = movementPoint(
      ZONE,
      input({ beatIndex, beatPhase: 0.3, figure: "cercle" }),
    );

    expect(impose).toEqual(naturel);
  });

  test("la planification lit la même figure que le point", () => {
    const bounds = limits({
      distanceM: 2,
      panMaxSpeedDegPerSec: 30,
      tiltMaxSpeedDegPerSec: 30,
      beatPeriodSec: 0.25,
    });
    const vague = planMovement(ZONE, input({ beatIndex: 5, figure: "vague" }), bounds);
    const balayage = planMovement(
      ZONE,
      input({ beatIndex: 5, figure: "balayage" }),
      bounds,
    );

    // La vague a un second harmonique : à limites égales, elle demande plus de
    // réduction ou d'étirement que le balayage.
    expect(vague.amplitudeScale).toBeLessThanOrEqual(balayage.amplitudeScale);
  });
});

describe("figure plafond", () => {
  test("monte la cible au plafond quand la hauteur de salle est fournie", () => {
    const point = movementPoint(
      ZONE,
      input({ beatIndex: 5, beatPhase: 0.25, figure: "plafond", ceilingHeightM: 4 }),
    );

    expect(point.y).toBeCloseTo(4, 6);
  });

  test("sans hauteur de plafond, elle reste à la hauteur de la zone", () => {
    const point = movementPoint(ZONE, input({ beatIndex: 5, figure: "plafond" }));

    expect(point.y).toBeCloseTo(ZONE.height, 6);
  });

  test("fait partie du vocabulaire et des rôles", () => {
    expect(MOVEMENT_KINDS).toContain("plafond");
    expect(ROLE_MOVEMENTS.refrain).toContain("plafond");
  });
});

describe("mouvement par rôle", () => {
  const ROLES: readonly SceneRole[] = [
    "intro",
    "couplet",
    "montee",
    "refrain",
    "drop",
    "finale",
  ];

  test("chaque rôle a des figures valides dans le vocabulaire", () => {
    for (const role of ROLES) {
      expect(ROLE_MOVEMENTS[role].length).toBeGreaterThan(0);
      for (const figure of ROLE_MOVEMENTS[role]) expect(MOVEMENT_KINDS).toContain(figure);
    }
  });

  test("le tirage par rôle reste dans son vocabulaire et ne répète pas de suite", () => {
    for (const role of ROLES) {
      let previous: string | null = null;
      for (let phraseIndex = 0; phraseIndex < 40; phraseIndex += 1) {
        const input = { role, mood: "pulse" as const, seed: 9, cueIndex: 2, phraseIndex };
        const figure = movementForRole(input);
        expect(ROLE_MOVEMENTS[role]).toContain(figure);
        expect(movementForRole(input)).toBe(figure);
        if (previous !== null) expect(figure).not.toBe(previous);
        previous = figure;
      }
    }
  });

  test("un couplet calme prend les figures de repos, un refrain garde les siennes", () => {
    let vuCalm = false;
    for (let phraseIndex = 0; phraseIndex < 20; phraseIndex += 1) {
      const calm = movementForRole({
        role: "couplet",
        mood: "calme",
        seed: 5,
        cueIndex: 1,
        phraseIndex,
      });
      expect(CALM_MOVEMENTS).toContain(calm);
      if (calm === "balayage") vuCalm = true;
    }
    expect(vuCalm).toBe(true);
    for (let phraseIndex = 0; phraseIndex < 20; phraseIndex += 1) {
      const refrain = movementForRole({
        role: "refrain",
        mood: "calme",
        seed: 5,
        cueIndex: 1,
        phraseIndex,
      });
      expect(ROLE_MOVEMENTS.refrain).toContain(refrain);
    }
  });
});
