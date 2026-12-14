import { describe, expect, test } from "bun:test";

import { buildEndingPlan, outroStateAt } from "../../src/core/lyrics";
import { renderFrame, setFrameObserver } from "../../src/core/render";
import { buildShowPlan } from "../../src/core/show";
import { TrackView } from "../../src/core/view";
import { DEFAULT_SETTINGS } from "../../src/types";
import type { Analysis, EndingDetection, LyricLine, LyricsCues } from "../../src/types";
import { fakeContext } from "../support/fake_canvas";

function lyrics(lines: LyricLine[]): LyricsCues {
  return {
    recordId: 1,
    wordSynced: lines.some((line) => line.words.length > 0),
    keywords: [],
    chorusLines: [],
    lines,
    source: "heuristic",
  };
}

function line(text: string, startSec: number, endSec: number, words: string[] = []): LyricLine {
  const span = Math.max(1, endSec - startSec);
  return {
    text,
    startMs: startSec * 1000,
    endMs: endSec * 1000,
    words: words.map((word, index) => {
      const from = startSec + (span * index) / words.length;
      const to = startSec + (span * (index + 1)) / words.length;
      return { text: word, startMs: Math.round(from * 1000), endMs: Math.round(to * 1000) };
    }),
  };
}

function analysis(overrides: Partial<Analysis> = {}): Analysis {
  return {
    schema: 2,
    duration: 40,
    tempo: 120,
    beatCount: 80,
    beatPeriod: 0.5,
    beats: Array.from({ length: 81 }, (_, index) => index * 0.5),
    onsets: [],
    energy: [
      [0, 0.3],
      [20, 0.6],
      [40, 0.2],
    ],
    bass: [
      [0, 0.5],
      [40, 0.4],
    ],
    mid: [
      [0, 0.4],
      [40, 0.3],
    ],
    high: [
      [0, 0.3],
      [40, 0.2],
    ],
    sections: [],
    builds: [],
    ...overrides,
  };
}

function decayEnding(overrides: Partial<EndingDetection> = {}): EndingDetection {
  return {
    lastBeat: 29.5,
    lastOnset: 30,
    lastPulse: 29.5,
    decayStart: 30,
    musicEnd: 35,
    silenceStart: 35,
    kind: "decay",
    ...overrides,
  };
}

describe("extinction de fin de morceau", () => {
  test("sans paroles ni queue analysée, repli borné sur les dernières secondes", () => {
    const early = outroStateAt(undefined, 30, 40);
    expect(early.fade).toBe(1);
    expect(early.start).toBeGreaterThan(36);
    expect(outroStateAt(undefined, 40, 40).fade).toBe(0);
    expect(outroStateAt(lyrics([]), 39, 40).fade).toBeLessThan(1);
  });

  test("le morceau se termine sur la voix : coupe propre à la fin", () => {
    const cues = lyrics([line("dernière phrase", 10, 40, ["dernière", "phrase"])]);
    expect(outroStateAt(cues, 39, 40).fade).toBe(1);
    expect(outroStateAt(cues, 40, 40).fade).toBe(0);
  });

  test("une queue instrumentale s'éteint en 2 à 4 s puis tient le noir", () => {
    const data = analysis({
      ending: decayEnding(),
      duration: 35,
    });
    // Dernier son à 30, silence à 35 : le plan tient un court instant, descend
    // en 2 à 4 s et garde un noir bref avant la fin.
    const plan = buildEndingPlan(data);
    expect(plan.kind).toBe("decay");
    expect(plan.source).toBe("analyse");
    expect(plan.start).toBeGreaterThanOrEqual(30);
    expect(plan.start).toBeLessThanOrEqual(31);
    const fadeDuration = plan.blackAt - plan.start;
    expect(fadeDuration).toBeGreaterThanOrEqual(2);
    expect(fadeDuration).toBeLessThanOrEqual(4);
    expect(plan.blackAt).toBeLessThanOrEqual(35);
    expect(35 - plan.blackAt).toBeLessThanOrEqual(0.8 + 1e-9);

    expect(outroStateAt(undefined, 30, 35, plan).fade).toBe(1);
    const middle = outroStateAt(undefined, (plan.start + plan.blackAt) / 2, 35, plan);
    expect(middle.fade).toBeGreaterThan(0);
    expect(middle.fade).toBeLessThan(1);
    expect(outroStateAt(undefined, plan.blackAt, 35, plan).fade).toBe(0);
    expect(outroStateAt(undefined, 35, 35, plan).fade).toBe(0);
  });

  test("une fin abrupte coupe court sans inventer de longue queue", () => {
    const abrupt = analysis({
      duration: 40,
      ending: decayEnding({
        kind: "abrupt",
        decayStart: 40,
        musicEnd: 40,
        silenceStart: undefined,
      }),
    });
    const plan = buildEndingPlan(abrupt);
    expect(plan.kind).toBe("abrupt");
    expect(plan.start).toBeGreaterThan(39.5);
    expect(plan.blackAt).toBeCloseTo(40, 5);
    expect(plan.blackAt - plan.start).toBeLessThanOrEqual(0.5);
    expect(outroStateAt(undefined, 39, 40, plan).fade).toBe(1);
    expect(outroStateAt(undefined, 40, 40, plan).fade).toBe(0);
  });

  test("une fin abrupte suivie d'un silence coupe à la fin de la musique", () => {
    const abrupt = analysis({
      duration: 40,
      ending: decayEnding({
        kind: "abrupt",
        decayStart: 30,
        musicEnd: 30,
        silenceStart: 30,
      }),
    });
    const plan = buildEndingPlan(abrupt);
    expect(plan.kind).toBe("abrupt");
    expect(plan.start).toBeCloseTo(30, 5);
    expect(plan.blackAt - plan.start).toBeLessThanOrEqual(0.5);
    expect(outroStateAt(undefined, 35, 40, plan).fade).toBe(0);
  });

  test("même sortie pour un morceau instrumental et le même morceau avec paroles", () => {
    const instrumental = analysis({ duration: 40, ending: decayEnding() });
    const chante = analysis({
      duration: 40,
      ending: decayEnding(),
      lyrics: lyrics([line("la dernière phrase", 25, 30, ["la", "dernière", "phrase"])]),
    });
    const planInstrumental = buildEndingPlan(instrumental);
    const planChante = buildEndingPlan(chante);
    expect(planChante).toEqual(planInstrumental);
    for (const t of [30, 31, 32, 34, 36, 38, 40]) {
      expect(outroStateAt(chante.lyrics, t, 40, planChante).fade).toBe(
        outroStateAt(undefined, t, 40, planInstrumental).fade,
      );
    }
  });

  test("la descente est monotone : jamais un retour de lumière", () => {
    const cues = lyrics([line("la fin", 0, 20, ["la", "fin"])]);
    const plan = buildEndingPlan(analysis({ duration: 40, lyrics: cues }));
    let previous = 1;
    for (let t = 0; t <= 40; t += 0.25) {
      const fade = outroStateAt(cues, t, 40, plan).fade;
      expect(fade).toBeLessThanOrEqual(previous + 1e-9);
      previous = fade;
    }
    expect(previous).toBe(0);
  });

  test("une queue courte s'éteint sans étirer la descente", () => {
    const cues = lyrics([line("dernière phrase", 30, 39, ["dernière", "phrase"])]);
    const plan = buildEndingPlan(analysis({ duration: 40, lyrics: cues }));
    expect(plan.start).toBeGreaterThanOrEqual(39);
    expect(plan.blackAt).toBeCloseTo(40, 5);
    expect(plan.blackAt - plan.start).toBeLessThanOrEqual(1.5);
  });

  test("un dernier mot isolé garde une seule lyre allumée", () => {
    const cues = lyrics([
      line("une phrase entière", 5, 20, ["une", "phrase", "entière"]),
      line("ouais", 30, 31, ["ouais"]),
    ]);
    const plan = buildEndingPlan(analysis({ duration: 40, lyrics: cues }));
    const pendantLeMot = outroStateAt(cues, 30.5, 40, plan);
    expect(pendantLeMot.fade).toBeLessThan(1);
    expect(pendantLeMot.lyre).toBeGreaterThan(0);
    // Le rappel s'arrête avec le mot, même si le noir n'est pas encore complet.
    expect(outroStateAt(cues, 35, 40, plan).lyre).toBe(0);
    // Et le morceau finit bien complètement noir.
    expect(outroStateAt(cues, 40, 40, plan).fade).toBe(0);
  });

  test("une vraie phrase finale n'est pas traitée comme un rappel", () => {
    const cues = lyrics([
      line("une phrase entière", 5, 20, ["une", "phrase", "entière"]),
      line("ce n'est pas un rappel", 30, 31, ["ce", "n'est", "pas", "un", "rappel"]),
    ]);
    const plan = buildEndingPlan(analysis({ duration: 40, lyrics: cues }));
    expect(outroStateAt(cues, 30.5, 40, plan).lyre).toBe(0);
  });
});

describe("noir final au rendu", () => {
  test("la scène s'éteint mais la barre du cadre reste allumée", () => {
    const data = analysis({
      duration: 40,
      ending: decayEnding(),
      lyrics: lyrics([line("la fin", 0, 20, ["la", "fin"])]),
    });
    const { ctx, operations } = fakeContext();
    renderFrame({
      ctx,
      width: 640,
      height: 360,
      dpr: 1,
      time: 40,
      view: new TrackView(data),
      plan: buildShowPlan(data, false),
      settings: DEFAULT_SETTINGS,
      reducedMotion: false,
      quality: 1,
      frame: 2400,
    });
    // Le noir final couvre tout l'écran...
    const noir = operations.lastIndexOf("fillStyle:#000");
    expect(noir).toBeGreaterThan(-1);
    expect(operations.slice(noir)).toContain("fillRect:0.0,0.0,640.0,360.0");
    // ... puis la bordure est redessinée par-dessus : les diodes restent la
    // seule lumière de l'image.
    expect(operations.slice(noir).some((operation) => operation.startsWith("arc:"))).toBe(true);
  });

  test("un morceau instrumental s'éteint aussi à la fin", () => {
    const data = analysis({ duration: 40, ending: decayEnding() });
    const plan = buildShowPlan(data, false);
    const end = plan.ending!;
    const { ctx, operations } = fakeContext();
    renderFrame({
      ctx,
      width: 640,
      height: 360,
      dpr: 1,
      time: end.blackAt,
      view: new TrackView(data),
      plan,
      settings: DEFAULT_SETTINGS,
      reducedMotion: false,
      quality: 1,
      frame: 2400,
    });
    expect(operations).toContain("fillStyle:#000");
  });

  test("le rendu transmet la sortie au DMX jusqu'au noir", () => {
    const data = analysis({ duration: 40, ending: decayEnding() });
    const plan = buildShowPlan(data, false);
    const end = plan.ending!;
    const captured: number[] = [];
    setFrameObserver((frame) => {
      if (frame.outro !== undefined) captured.push(frame.outro);
    });
    try {
      for (const time of [end.start, end.blackAt]) {
        const { ctx } = fakeContext();
        renderFrame({
          ctx,
          width: 640,
          height: 360,
          dpr: 1,
          time,
          view: new TrackView(data),
          plan,
          settings: DEFAULT_SETTINGS,
          reducedMotion: false,
          quality: 1,
          frame: 2400,
        });
      }
    } finally {
      setFrameObserver(null);
    }
    expect(captured[0]).toBeCloseTo(1, 5);
    expect(captured[1]).toBe(0);
  });

  test("une fin abrupte rend une image noire à la durée exacte", () => {
    const data = analysis({
      duration: 40,
      ending: decayEnding({
        kind: "abrupt",
        decayStart: 40,
        musicEnd: 40,
        silenceStart: undefined,
      }),
    });
    const { ctx, operations } = fakeContext();
    renderFrame({
      ctx,
      width: 640,
      height: 360,
      dpr: 1,
      time: 40,
      view: new TrackView(data),
      plan: buildShowPlan(data, false),
      settings: DEFAULT_SETTINGS,
      reducedMotion: false,
      quality: 1,
      frame: 2400,
    });
    expect(operations).toContain("fillStyle:#000");
  });

  test("la veilleuse éclaire la salle après le noir de sortie", () => {
    const data = analysis({ duration: 40, ending: decayEnding() });
    const plan = buildShowPlan(data, false);
    const { ctx, operations } = fakeContext();
    let frameVeilleuse = 0;
    setFrameObserver((frame) => {
      frameVeilleuse = frame.veilleuse ?? 0;
    });
    try {
      renderFrame({
        ctx,
        width: 640,
        height: 360,
        dpr: 1,
        time: 40,
        view: new TrackView(data),
        plan,
        settings: DEFAULT_SETTINGS,
        reducedMotion: false,
        quality: 1,
        frame: 2400,
        veilleuse: 0.12,
      });
    } finally {
      setFrameObserver(null);
    }
    expect(frameVeilleuse).toBeCloseTo(0.12, 6);
    const noir = operations.lastIndexOf("fillStyle:#000");
    expect(noir).toBeGreaterThan(-1);
    const apresNoir = operations.slice(noir);
    // Une lueur colorée couvre l'écran après le noir, puis la bordure reste la
    // dernière lumière dessinée.
    const pleins = apresNoir.filter((operation) => operation === "fillRect:0.0,0.0,640.0,360.0");
    expect(pleins.length).toBeGreaterThanOrEqual(2);
    const lueur = apresNoir.findIndex((operation) => operation.startsWith("fillStyle:rgba("));
    expect(lueur).toBeGreaterThan(-1);
    expect(lueur).toBeLessThan(apresNoir.lastIndexOf("fillRect:0.0,0.0,640.0,360.0"));
  });

  test("sans veilleuse, la fin reste complètement noire", () => {
    const data = analysis({ duration: 40, ending: decayEnding() });
    const { ctx, operations } = fakeContext();
    renderFrame({
      ctx,
      width: 640,
      height: 360,
      dpr: 1,
      time: 40,
      view: new TrackView(data),
      plan: buildShowPlan(data, false),
      settings: DEFAULT_SETTINGS,
      reducedMotion: false,
      quality: 1,
      frame: 2400,
    });
    const noir = operations.lastIndexOf("fillStyle:#000");
    const pleins = operations
      .slice(noir)
      .filter((operation) => operation === "fillRect:0.0,0.0,640.0,360.0").length;
    // Seul le noir final couvre tout l'écran.
    expect(pleins).toBe(1);
  });

  test("avant la fin, aucun voile de sortie n'est ajouté", () => {
    const data = analysis({ duration: 40, ending: decayEnding() });
    const { ctx, operations } = fakeContext();
    renderFrame({
      ctx,
      width: 640,
      height: 360,
      dpr: 1,
      time: 20,
      view: new TrackView(data),
      plan: buildShowPlan(data, false),
      settings: DEFAULT_SETTINGS,
      reducedMotion: false,
      quality: 1,
      frame: 1200,
    });
    expect(operations).not.toContain("fillStyle:#000");
  });
});
