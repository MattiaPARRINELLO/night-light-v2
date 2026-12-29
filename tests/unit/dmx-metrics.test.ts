/**
 * Tests du réducteur de métriques DMX.
 *
 * Le réducteur est une fonction pure : les cas couvrent les moyennes, le p95,
 * le contraste, le noir, le strobe et ses fenêtres, la teinte circulaire, les
 * angles, le repos, et les valeurs non finies.
 */

import { describe, expect, test } from "bun:test";

import {
  computeDmxMetrics,
  computeDmxMetricsByCue,
  type DmxFixtureReading,
  type DmxMetrics,
  type DmxSample,
} from "../../src/core/dmx/metrics";

function reading(
  overrides: Partial<DmxFixtureReading> & { fixtureId: string },
): DmxFixtureReading {
  return {
    side: "centre",
    role: "ambiance",
    dimmer: 0,
    strobe: 0,
    hueDeg: null,
    panDeg: null,
    tiltDeg: null,
    ...overrides,
  };
}

function sample(
  time: number,
  fixtures: DmxFixtureReading[],
  resting = false,
): DmxSample {
  return { time, fixtures, resting };
}

function singleDimmer(
  values: readonly number[],
  stepSec = 1,
  overrides: Partial<DmxFixtureReading> = {},
): DmxSample[] {
  return values.map((dimmer, index) =>
    sample(index * stepSec, [reading({ fixtureId: "par-1", dimmer, ...overrides })]),
  );
}

function collectNumbers(value: unknown, out: number[] = []): number[] {
  if (typeof value === "number") {
    out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectNumbers(entry, out);
    return out;
  }
  if (value !== null && typeof value === "object") {
    for (const entry of Object.values(value)) collectNumbers(entry, out);
  }
  return out;
}

function expectFinite(metrics: DmxMetrics): void {
  for (const value of collectNumbers(metrics)) expect(Number.isFinite(value)).toBe(true);
}

describe("cas vide", () => {
  test("aucun échantillon ne produit que des zéros lisibles", () => {
    const metrics = computeDmxMetrics([]);

    expect(metrics.sampledFrames).toBe(0);
    expect(metrics.durationSec).toBe(0);
    expect(metrics.fixtureCount).toBe(0);
    expect(metrics.dimmerMean).toBe(0);
    expect(metrics.dimmerP95).toBe(0);
    expect(metrics.dimmerStdDev).toBe(0);
    expect(metrics.blackShare).toBe(0);
    expect(metrics.strobeShare).toBe(0);
    expect(metrics.strobeEventsPerMinute).toBe(0);
    expect(metrics.strobeFrequencyChangesPerMinute).toBe(0);
    expect(metrics.strobeMaxContinuousSec).toBe(0);
    expect(metrics.strobeMinHoldSec).toBe(0);
    expect(metrics.strobeHardware).toEqual({
      frequencyChangesPerMinute: 0,
      maxContinuousSec: 0,
      minHoldSec: 0,
    });
    expect(metrics.strobeSoftware).toEqual({
      frequencyChangesPerMinute: 0,
      maxContinuousSec: 0,
      minHoldSec: 0,
    });
    expect(metrics.hueStdDevDeg).toBeNull();
    expect(metrics.fixtures).toEqual([]);
    expect(metrics.windows).toEqual([]);
    expect(metrics.rest.frames).toBe(0);
    expectFinite(metrics);
  });
});

describe("dimmer", () => {
  test("moyenne, p95 et contraste temporel", () => {
    const metrics = computeDmxMetrics(singleDimmer([0.2, 0.4, 0.6, 0.8]));

    expect(metrics.dimmerMean).toBeCloseTo(0.5, 6);
    expect(metrics.dimmerP95).toBeCloseTo(0.8, 6);
    expect(metrics.dimmerStdDev).toBeCloseTo(Math.sqrt(0.05), 6);
    expect(metrics.blackShare).toBe(0);
    expect(metrics.fixtures[0]?.dimmerStdDev).toBeCloseTo(Math.sqrt(0.05), 6);
  });

  test("une lumière constante n'a aucun contraste", () => {
    const metrics = computeDmxMetrics(singleDimmer([0.4, 0.4, 0.4]));

    expect(metrics.dimmerStdDev).toBeCloseTo(0, 12);
    expect(metrics.dimmerMean).toBeCloseTo(0.4, 6);
  });

  test("le noir suit le seuil demandé", () => {
    const metrics = computeDmxMetrics(singleDimmer([0, 0.01, 0.05, 0.5]), {
      blackThreshold: 0.02,
    });

    expect(metrics.blackShare).toBeCloseTo(0.5, 6);
    expect(metrics.fixtures[0]?.blackShare).toBeCloseTo(0.5, 6);
  });
});

describe("strobe", () => {
  test("deux salves séparées par plus que la fenêtre font deux événements", () => {
    const active = reading({ fixtureId: "wash-1", dimmer: 0.5, strobe: 1 });
    const idle = reading({ fixtureId: "wash-1", dimmer: 0.2 });
    const samples = [
      sample(0, [active]),
      sample(0.1, [active]),
      sample(0.2, [active]),
      sample(0.4, [idle]),
      sample(0.5, [active]),
      sample(0.6, [active]),
    ];

    const metrics = computeDmxMetrics(samples, { eventGapSec: 0.15 });

    expect(metrics.strobeEventCount).toBe(2);
    expect(metrics.strobeShare).toBeCloseTo(5 / 6, 6);
    // 0,6 s de morceau : deux événements valent 200 par minute.
    expect(metrics.strobeEventsPerMinute).toBeCloseTo(200, 6);
    expect(metrics.fixtures[0]?.strobeEventCount).toBe(2);
  });

  test("une fenêtre plus large fusionne les salves", () => {
    const active = reading({ fixtureId: "wash-1", strobe: 1 });
    const idle = reading({ fixtureId: "wash-1" });
    const samples = [
      sample(0, [active]),
      sample(0.1, [active]),
      sample(0.4, [idle]),
      sample(0.5, [active]),
    ];

    const metrics = computeDmxMetrics(samples, { eventGapSec: 0.5 });

    expect(metrics.strobeEventCount).toBe(1);
  });

  test("le seuil de strobe ignore les résidus", () => {
    const samples = singleDimmer([0.5, 0.5], 1, { strobe: 0.005 });

    const metrics = computeDmxMetrics(samples, { strobeThreshold: 0.01 });

    expect(metrics.strobeShare).toBe(0);
    expect(metrics.strobeEventCount).toBe(0);
  });
});

describe("fenêtres temporelles", () => {
  test("découpe le morceau et calcule chaque fenêtre", () => {
    const samples = Array.from({ length: 20 }, (_, index) =>
      sample(
        index,
        [
          reading({
            fixtureId: "par-1",
            dimmer: index < 10 ? 0.2 : 0.8,
            strobe: index >= 15 ? 1 : 0,
          }),
        ],
      ),
    );

    const metrics = computeDmxMetrics(samples, { windowSec: 10 });

    expect(metrics.windows.length).toBe(2);
    expect(metrics.windows[0]).toMatchObject({ startSec: 0, endSec: 10, frames: 10 });
    expect(metrics.windows[0]?.dimmerMean).toBeCloseTo(0.2, 6);
    expect(metrics.windows[0]?.strobeShare).toBe(0);
    expect(metrics.windows[1]).toMatchObject({ startSec: 10, endSec: 20, frames: 10 });
    expect(metrics.windows[1]?.dimmerMean).toBeCloseTo(0.8, 6);
    expect(metrics.windows[1]?.strobeShare).toBeCloseTo(0.5, 6);
  });
});

describe("teinte", () => {
  test("une teinte constante n'a aucune variance", () => {
    const samples = [0, 1, 2, 3].map((time) =>
      sample(time, [reading({ fixtureId: "par-1", hueDeg: 90 })]),
    );

    expect(computeDmxMetrics(samples).hueStdDevDeg).toBeCloseTo(0, 6);
    expect(computeDmxMetrics(samples).fixtures[0]?.hueStdDevDeg).toBeCloseTo(0, 6);
  });

  test("un tour complet sature l'écart circulaire à 180°", () => {
    const hues = [0, 90, 180, 270];
    const samples = hues.map((hueDeg, index) =>
      sample(index, [reading({ fixtureId: "par-1", hueDeg })]),
    );

    expect(computeDmxMetrics(samples).hueStdDevDeg).toBeCloseTo(180, 6);
  });

  test("deux teintes proches restent sous 90°", () => {
    const samples = [0, 90, 0, 90].map((hueDeg, index) =>
      sample(index, [reading({ fixtureId: "par-1", hueDeg })]),
    );

    const metrics = computeDmxMetrics(samples);

    expect(metrics.hueStdDevDeg).not.toBeNull();
    expect(metrics.hueStdDevDeg!).toBeCloseTo(47.702, 2);
  });
});

describe("mouvement", () => {
  test("vitesse angulaire moyenne et pointe depuis les angles", () => {
    const pans = [0, 10, 30, 60];
    const samples = pans.map((panDeg, index) =>
      sample(index, [reading({ fixtureId: "wash-1", panDeg, tiltDeg: 0 })]),
    );

    const metrics = computeDmxMetrics(samples);

    expect(metrics.fixtures[0]?.angularSpeedMeanDegPerSec).toBeCloseTo(20, 6);
    expect(metrics.fixtures[0]?.angularSpeedMaxDegPerSec).toBeCloseTo(30, 6);
    expect(metrics.angularSpeedMeanDegPerSec).toBeCloseTo(20, 6);
    expect(metrics.angularSpeedMaxDegPerSec).toBeCloseTo(30, 6);
  });

  test("un pan qui passe par 360° suit le plus court chemin", () => {
    const samples = [
      sample(0, [reading({ fixtureId: "wash-1", panDeg: 350, tiltDeg: 0 })]),
      sample(1, [reading({ fixtureId: "wash-1", panDeg: 10, tiltDeg: 0 })]),
    ];

    const metrics = computeDmxMetrics(samples);

    expect(metrics.fixtures[0]?.angularSpeedMeanDegPerSec).toBeCloseTo(20, 6);
  });

  test("un appareil fixe ne bouge pas", () => {
    const samples = singleDimmer([0.4, 0.4]);

    const metrics = computeDmxMetrics(samples);

    expect(metrics.fixtures[0]?.angularSpeedMeanDegPerSec).toBe(0);
    expect(metrics.fixtures[0]?.angularSpeedMaxDegPerSec).toBe(0);
  });
});

describe("répartition et repos", () => {
  test("agrège par côté et trie les appareils", () => {
    const samples = [0, 1].map((time) =>
      sample(time, [
        reading({ fixtureId: "par-2", side: "droite", dimmer: 0.8 }),
        reading({ fixtureId: "par-1", side: "gauche", dimmer: 0.2 }),
      ]),
    );

    const metrics = computeDmxMetrics(samples);

    expect(metrics.fixtures.map((fixture) => fixture.fixtureId)).toEqual(["par-1", "par-2"]);
    expect(metrics.sides.gauche.dimmerMean).toBeCloseTo(0.2, 6);
    expect(metrics.sides.droite.dimmerMean).toBeCloseTo(0.8, 6);
    expect(metrics.sides.centre.frames).toBe(0);
  });

  test("compte le temps et le strobe des fenêtres de repos", () => {
    const active = reading({ fixtureId: "wash-1", dimmer: 0.6, strobe: 1 });
    const samples = [
      sample(0, [active], true),
      sample(1, [active], true),
      sample(2, [active], true),
      sample(3, [reading({ fixtureId: "wash-1", dimmer: 0.6 })], false),
    ];

    const metrics = computeDmxMetrics(samples);

    expect(metrics.rest.frames).toBe(3);
    expect(metrics.rest.durationSec).toBeCloseTo(2, 6);
    expect(metrics.rest.strobeShare).toBeCloseTo(1, 6);
    expect(metrics.rest.dimmerMean).toBeCloseTo(0.6, 6);
  });
});

describe("valeurs non finies", () => {
  test("neutralise les entrées aberrantes sans produire de NaN", () => {
    const samples = [
      sample(Number.NaN, [reading({ fixtureId: "par-1", dimmer: 1 })]),
      sample(0, [
        reading({
          fixtureId: "par-1",
          dimmer: Number.NaN,
          strobe: Number.POSITIVE_INFINITY,
          hueDeg: Number.NaN,
          panDeg: Number.POSITIVE_INFINITY,
          tiltDeg: Number.NEGATIVE_INFINITY,
        }),
      ]),
      sample(1, [
        reading({
          fixtureId: "par-1",
          dimmer: 0.5,
          strobe: Number.NEGATIVE_INFINITY,
          hueDeg: Number.POSITIVE_INFINITY,
          panDeg: 10,
          tiltDeg: 5,
        }),
      ]),
    ];

    const metrics = computeDmxMetrics(samples);

    expect(metrics.sampledFrames).toBe(2);
    expect(metrics.fixtures[0]?.frames).toBe(2);
    expect(metrics.fixtures[0]?.dimmerMean).toBeCloseTo(0.25, 6);
    expect(metrics.fixtures[0]?.strobeShare).toBe(0);
    expect(metrics.hueStdDevDeg).toBeNull();
    expect(metrics.fixtures[0]?.angularSpeedMaxDegPerSec).toBe(0);
    expectFinite(metrics);
  });

  test("une durée nulle ne divise pas par zéro", () => {
    const metrics = computeDmxMetrics([
      sample(0, [reading({ fixtureId: "wash-1", strobe: 1 })]),
    ]);

    expect(metrics.durationSec).toBe(0);
    expect(metrics.strobeEventCount).toBe(1);
    expect(metrics.strobeEventsPerMinute).toBe(0);
    expectFinite(metrics);
  });
});

describe("cues", () => {
  test("découpe les échantillons par fenêtre demi-ouverte et conserve le rôle", () => {
    const samples = [0, 1, 2, 3].map((time) =>
      sample(time, [reading({ fixtureId: "wash-1", dimmer: time / 10 })]),
    );

    const cues = computeDmxMetricsByCue(samples, [
      { cue: "couplet", role: "couplet", startSec: 0, endSec: 2 },
      { cue: "refrain", role: "refrain", startSec: 2, endSec: 4 },
    ]);

    expect(cues.map((cue) => cue.cue)).toEqual(["couplet", "refrain"]);
    expect(cues[0]).toMatchObject({ role: "couplet", startSec: 0, endSec: 2, sampledFrames: 2 });
    expect(cues[0]?.dimmerMean).toBeCloseTo(0.05, 6);
    expect(cues[1]).toMatchObject({ role: "refrain", startSec: 2, endSec: 4, sampledFrames: 2 });
    expect(cues[1]?.dimmerMean).toBeCloseTo(0.25, 6);
    expectFinite(cues[0]!);
    expectFinite(cues[1]!);
  });

  test("trie les cues et rend des zéros lisibles pour un cue vide", () => {
    const samples = [sample(1, [reading({ fixtureId: "par-1", dimmer: 0.4 })])];
    const cues = computeDmxMetricsByCue(samples, [
      { cue: "b", startSec: 5, endSec: 6 },
      { cue: "a", role: "intro", startSec: 0, endSec: 2 },
    ]);

    expect(cues.map((cue) => cue.cue)).toEqual(["a", "b"]);
    expect(cues[0]?.sampledFrames).toBe(1);
    expect(cues[1]?.sampledFrames).toBe(0);
    expect(cues[1]?.dimmerMean).toBe(0);
    expect(cues[1]?.windows).toEqual([]);
    expectFinite(cues[1]!);
  });

  test("neutralise une fenêtre aux bornes non finies", () => {
    const samples = [sample(0, [reading({ fixtureId: "par-1", dimmer: 0.5 })])];
    const cues = computeDmxMetricsByCue(samples, [
      { cue: "bad", startSec: Number.NaN, endSec: Number.POSITIVE_INFINITY },
    ]);

    expect(cues[0]).toMatchObject({ cue: "bad", role: null, startSec: 0, endSec: 0 });
    expect(cues[0]?.sampledFrames).toBe(0);
    expectFinite(cues[0]!);
  });
});

describe("tenue et continuité du strobe", () => {
  test("un changement précoce de fréquence abaisse la tenue minimale", () => {
    const samples = [0, 1, 2, 3, 4, 5, 6].map((time) =>
      sample(time, [
        reading({
          fixtureId: "wash-1",
          strobeChannel: time < 2 ? 64 : 128,
        }),
      ]),
    );

    const metrics = computeDmxMetrics(samples);

    expect(metrics.strobeHardware.frequencyChangesPerMinute).toBeCloseTo(10, 6);
    expect(metrics.strobeHardware.maxContinuousSec).toBeCloseTo(6, 6);
    expect(metrics.strobeHardware.minHoldSec).toBeCloseTo(2, 6);
    expect(metrics.strobeFrequencyChangesPerMinute).toBeCloseTo(10, 6);
    expect(metrics.strobeMaxContinuousSec).toBeCloseTo(6, 6);
    expect(metrics.strobeMinHoldSec).toBeCloseTo(2, 6);
    expect(metrics.fixtures[0]?.strobeMinHoldSec).toBeCloseTo(2, 6);
  });

  test("une dernière fréquence tenue brièvement compte dans la tenue minimale", () => {
    const samples = [0, 1, 2, 3, 4, 5, 6].map((time) =>
      sample(time, [
        reading({
          fixtureId: "wash-1",
          strobeChannel: time < 4 ? 64 : 128,
        }),
      ]),
    );

    const metrics = computeDmxMetrics(samples);

    expect(metrics.strobeHardware.minHoldSec).toBeCloseTo(2, 6);
    expect(metrics.strobeMinHoldSec).toBeCloseTo(2, 6);
  });

  test("une coupure à zéro ne masque pas une tenue trop courte entre deux vitesses", () => {
    const values = [64, 0, 128, 128, 128, 128, 128];
    const samples = values.map((strobeChannel, time) =>
      sample(time, [reading({ fixtureId: "par-1", strobeChannel })]),
    );

    const metrics = computeDmxMetrics(samples);

    expect(metrics.strobeHardware.minHoldSec).toBeCloseTo(2, 6);
    // La plage continue s'arrête à la coupure, puis reprend à 2 secondes.
    expect(metrics.strobeHardware.maxContinuousSec).toBeCloseTo(4, 6);
  });

  test("lit la même stabilité sur le gate strobe logiciel", () => {
    const samples = [0, 1, 2, 3, 4, 5, 6].map((time) =>
      sample(time, [
        reading({
          fixtureId: "par-1",
          strobe: 1,
          strobeSoftwareHz: time < 3 ? 4 : 8,
        }),
      ]),
    );

    const metrics = computeDmxMetrics(samples);

    expect(metrics.strobeSoftware.frequencyChangesPerMinute).toBeCloseTo(10, 6);
    expect(metrics.strobeSoftware.maxContinuousSec).toBeCloseTo(6, 6);
    expect(metrics.strobeSoftware.minHoldSec).toBeCloseTo(3, 6);
    // Sans canal matériel, la mesure principale prend le gate logiciel.
    expect(metrics.strobeMinHoldSec).toBeCloseTo(3, 6);
    expect(metrics.strobeHardware.minHoldSec).toBe(0);
  });
});
