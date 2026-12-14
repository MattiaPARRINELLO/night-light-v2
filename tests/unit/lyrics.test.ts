import { describe, expect, it } from "bun:test";

import { chorusIntensityAt, chorusRanges, drawLyrics } from "../../src/core/lyrics";
import type { Palette } from "../../src/core/show";
import type { LyricLine, LyricsCues, Section } from "../../src/types";
import { fakeContext } from "../support/fake_canvas";

const palette = {
  name: "test",
  hue: 280,
  accent: 200,
  saturation: 0.6,
} as unknown as Palette;

function line(overrides: Partial<LyricLine> = {}): LyricLine {
  return { text: "", startMs: 0, endMs: 3_000, words: [], ...overrides };
}

function cues(lines: LyricLine[], overrides: Partial<LyricsCues> = {}): LyricsCues {
  return {
    recordId: 1,
    wordSynced: lines.some((item) => item.words.length > 0),
    keywords: [],
    chorusLines: [],
    shoutLines: [],
    lines,
    source: "heuristic",
    ...overrides,
  };
}

function drawnText(lyrics: LyricsCues, timeSec: number, beat = 0): string[] {
  const { ctx, operations } = fakeContext();
  drawLyrics(ctx, lyrics, timeSec, 1920, 1080, { palette, reduced: false, beat });
  return operations.filter((operation) => operation.startsWith("fillText:"));
}

function drawnScales(lyrics: LyricsCues, timeSec: number, beat = 0): string[] {
  const { ctx, operations } = fakeContext();
  drawLyrics(ctx, lyrics, timeSec, 1920, 1080, { palette, reduced: false, beat });
  return operations.filter((operation) => operation.startsWith("scale:"));
}

/** Tailles de police réellement utilisées pour dessiner, dans l'ordre. */
function drawnSizes(lyrics: LyricsCues, timeSec: number): number[] {
  const { ctx } = fakeContext();
  const sizes: number[] = [];
  const fillText = ctx.fillText.bind(ctx);
  ctx.fillText = (text: string) => {
    sizes.push(Number(/(\d+(?:\.\d+)?)px/.exec(ctx.font)?.[1] ?? 0));
    fillText(text, 0, 0);
  };
  drawLyrics(ctx, lyrics, timeSec, 1920, 1080, { palette, reduced: false, beat: 0 });
  return sizes;
}

function repeatedLine(): LyricsCues {
  return cues([
    line({
      text: "Soleil dans la bulle, Shifter pro' (Shifter pro')",
      words: [
        { text: "Soleil", startMs: 0, endMs: 600 },
        { text: "dans", startMs: 600, endMs: 900 },
        { text: "la", startMs: 900, endMs: 1_100 },
        { text: "bulle,", startMs: 1_100, endMs: 1_600 },
        { text: "Shifter", startMs: 1_600, endMs: 2_100 },
        { text: "pro'", startMs: 2_100, endMs: 2_400 },
        { text: "(Shifter", startMs: 2_400, endMs: 2_800 },
        { text: "pro')", startMs: 2_800, endMs: 3_000 },
      ],
    }),
  ]);
}

describe("rendu des paroles", () => {
  it("n'affiche le motif répété qu'au moment où il est chanté", () => {
    const lyrics = repeatedLine();

    // Avant le mot : la phrase se dit normalement, le motif n'est pas en avant.
    expect(drawnText(lyrics, 0.3)).toEqual(["fillText:SOLEIL"]);
    expect(drawnText(lyrics, 1.2)).toEqual(["fillText:BULLE,"]);

    // Au moment où il est chanté, le motif prend la scène.
    expect(drawnText(lyrics, 1.7)).toContain("fillText:SHIFTER");
  });

  it("frappe le motif à son occurrence sans battre avec le beat", () => {
    const lyrics = repeatedLine();

    // Le motif ne réagit pas au beat : même géométrie, quel que soit le temps fort.
    expect(drawnScales(lyrics, 1.7, 1)).toEqual(drawnScales(lyrics, 1.7, 0));

    // En revanche il frappe à son occurrence, puis se pose.
    const hit = drawnScales(lyrics, 1.62);
    const reste = drawnScales(lyrics, 1.95);
    expect(hit).not.toEqual(reste);
    expect(Number(hit[0]?.split(":")[1]?.split(",")[0])).toBeGreaterThan(
      Number(reste[0]?.split(":")[1]?.split(",")[0]),
    );
  });

  it("n'a aucun trou pendant une ligne, motif répété ou non", () => {
    const lines = [
      line({
        text: "Le J, c'est le S (ok), hum, j'sors le RS (vroum, vroum)",
        startMs: 0,
        endMs: 4_000,
      }),
      line({ text: "Une phrase sans répétition qui se chante normalement", startMs: 4_000, endMs: 7_000 }),
      line({
        text: "Jefe, Jefe, on arrivera sur le trône un peu blessé",
        startMs: 7_000,
        endMs: 11_000,
      }),
    ];
    const lyrics = cues(lines);

    for (const item of lines) {
      for (let ms = item.startMs + 220; ms < item.endMs - 220; ms += 70) {
        const texts = drawnText(lyrics, ms / 1000);
        expect(texts.length, `rien de dessiné à ${ms} ms`).toBeGreaterThan(0);
      }
    }
  });

  it("dessine le mot courant quand rien ne se répète", () => {
    const lyrics = cues([
      line({
        text: "premier deuxième troisième",
        words: [
          { text: "premier", startMs: 0, endMs: 500 },
          { text: "deuxième", startMs: 500, endMs: 1_200 },
          { text: "troisième", startMs: 1_200, endMs: 2_000 },
        ],
      }),
    ]);

    expect(drawnText(lyrics, 0.7)).toEqual(["fillText:DEUXIÈME"]);
  });

  it("ignore des timings de mots tassés au début de la ligne", () => {
    const lyrics = cues([
      line({
        text: "un deux trois quatre cinq six",
        startMs: 0,
        endMs: 6_000,
        words: [
          { text: "un", startMs: 0, endMs: 40 },
          { text: "deux", startMs: 40, endMs: 60 },
          { text: "trois", startMs: 60, endMs: 80 },
          { text: "quatre", startMs: 80, endMs: 100 },
          { text: "cinq", startMs: 100, endMs: 140 },
          { text: "six", startMs: 200, endMs: 6_000 },
        ],
      }),
    ]);

    // Avec les timings du fournisseur, « six » tiendrait toute la ligne et
    // s'afficherait dès 200 ms. L'estimation par syllabes répartit les mots.
    expect(drawnText(lyrics, 0.3)).not.toEqual(["fillText:SIX"]);
    expect(drawnText(lyrics, 3)).not.toEqual(["fillText:SIX"]);
    expect(drawnText(lyrics, 5.5)).toEqual(["fillText:SIX"]);
  });
});

describe("adlibs", () => {
  it("affiche une ligne d'adlib en petit, même si elle est marquée refrain", () => {
    const chorus = cues([line({ text: "le refrain", startMs: 0, endMs: 4_000 })], {
      chorusLines: [0],
    });
    const adlib = cues([line({ text: "(oh oh)", startMs: 0, endMs: 4_000 })], {
      chorusLines: [0],
    });

    const chorusSize = Math.max(...drawnSizes(chorus, 1));
    const adlibSize = Math.max(...drawnSizes(adlib, 1));
    expect(adlibSize).toBeLessThan(chorusSize * 0.7);
  });

  it("réduit l'adlib au milieu d'une phrase", () => {
    const lyrics = cues(
      [line({ text: "le refrain (oh oh)", startMs: 0, endMs: 4_000 })],
      { chorusLines: [0] },
    );

    const sizes = drawnSizes(lyrics, 1);
    const full = Math.max(...sizes);
    const small = Math.min(...sizes);
    expect(small).toBeGreaterThan(full * 0.4);
    expect(small).toBeLessThan(full * 0.8);
  });
});

describe("refrain des paroles", () => {
  const refrain = (): LyricsCues =>
    cues(
      [
        line({ text: "couplet", startMs: 0, endMs: 8_000 }),
        line({ text: "refrain une", startMs: 10_000, endMs: 14_000 }),
        line({ text: "refrain deux", startMs: 15_000, endMs: 20_000 }),
        line({ text: "couplet final", startMs: 24_000, endMs: 30_000 }),
      ],
      { chorusLines: [1, 2] },
    );

  it("vaut zéro sans paroles ou hors refrain", () => {
    expect(chorusIntensityAt(undefined, 12)).toBe(0);
    expect(chorusIntensityAt(cues([line({ text: "a", startMs: 0, endMs: 5_000 })]), 2)).toBe(0);
    expect(chorusIntensityAt(refrain(), 5)).toBe(0);
    expect(chorusIntensityAt(refrain(), 22)).toBe(0);
  });

  it("monte à plein pendant le refrain et fond sur les bords", () => {
    const lyrics = refrain();

    expect(chorusIntensityAt(lyrics, 12)).toBeCloseTo(1, 5);
    // Les deux lignes séparées de 1 s forment un seul bloc : la salle ne
    // retombe pas entre les deux.
    expect(chorusIntensityAt(lyrics, 14.5)).toBeCloseTo(1, 5);
    // Entrée et sortie progressives, jamais un interrupteur.
    expect(chorusIntensityAt(lyrics, 10.1)).toBeGreaterThan(0);
    expect(chorusIntensityAt(lyrics, 10.1)).toBeLessThan(1);
    expect(chorusIntensityAt(lyrics, 19.8)).toBeGreaterThan(0);
    expect(chorusIntensityAt(lyrics, 19.8)).toBeLessThan(1);
  });

  it("expose les blocs de refrain chanté fusionnés, même sans paroles", () => {
    const lyrics = cues(
      [
        line({ text: "refrain", startMs: 8_000, endMs: 12_000 }),
        line({ text: "refrain", startMs: 13_000, endMs: 16_000 }),
        line({ text: "pont", startMs: 20_000, endMs: 24_000 }),
      ],
      { chorusLines: [0, 1] },
    );
    expect(chorusRanges(lyrics)).toEqual([[8, 16]]);
    expect(chorusRanges(undefined)).toEqual([]);
    expect(chorusRanges(cues([line({ text: "x" })], { chorusLines: [] }))).toEqual([]);
  });

  it("tient jusqu'à la fin de la section quand le refrain continue", () => {
    const lyrics = refrain();
    const sections: Section[] = [
      { start: 8, end: 23, label: "intense", energy: 0.8, kind: "refrain" },
    ];

    // La dernière ligne de refrain se termine à 20 s, mais la section va à 23 s.
    expect(chorusIntensityAt(lyrics, 22, sections)).toBeCloseTo(1, 5);
    expect(chorusIntensityAt(lyrics, 22.9, sections)).toBeLessThan(1);
    // Hors de la section, rien ne change.
    expect(chorusIntensityAt(lyrics, 5, sections)).toBe(0);
  });

  it("ne prolonge pas un refrain hors section de refrain", () => {
    const lyrics = refrain();
    const sections: Section[] = [
      { start: 8, end: 23, label: "calme", energy: 0.4, kind: "couplet" },
    ];

    expect(chorusIntensityAt(lyrics, 20.5, sections)).toBe(0);
  });
});
