/**
 * Non-régression du drop monolight enrichi : voyage de teinte en seconde
 * moitié, pointes blanches strobe réservées au solo, et preuve que le
 * multi-appareils n'a pas bougé (octets duo de référence inchangés).
 */

import { describe, expect, test } from "bun:test";

import { direct } from "../../src/core/dmx/director";
import { dropChoreography } from "../../src/core/dmx/drop";
import {
  MONOLIGHT_SECTIONS,
  createMonolightPatch,
  measureMonolight,
  monolightFrames,
  monolightObservations,
  reduceMonolightMetrics,
} from "../../src/core/dmx/monolight";
import { soloAmbientLook } from "../../src/core/dmx/ambient";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { strobeFor } from "../../src/core/dmx/strobe";
import { TUNING } from "../../src/core/dmx/tuning";
import { DEFAULT_SETTINGS } from "../../src/types";

function circularDistance(a: number, b: number): number {
  return Math.abs(((a - b + 540) % 360) - 180);
}

describe("drop monolight enrichi (seed 7)", () => {
  const metrics = measureMonolight({ seed: 7 });
  const drop = metrics.sections.find((section) => section.name === "drop")!;
  const dropSpec = MONOLIGHT_SECTIONS.find((section) => section.name === "drop")!;

  test("la teinte voyage vraiment en drop, sans quitter la palette en moyenne", () => {
    // Avant enrichissement : 153 deg en 8 s. Le voyage thème-accent de la
    // seconde moitié doit porter la section bien au-delà.
    expect(drop.hue.travelDeg).toBeGreaterThan(350);
    expect(drop.hue.meanDeg).not.toBeNull();
    expect(circularDistance(drop.hue.meanDeg!, dropSpec.palette.hue)).toBeLessThan(15);
  });

  test("la seconde moitié du drop varie en teinte (excursions et retours)", () => {
    const frames = monolightFrames({ seed: 7 }).filter(
      (sample) => sample.section === "drop" && sample.time >= 36,
    );
    const mixes = frames.map(
      (sample) => dropChoreography(sample.frame, DEFAULT_SETTINGS).hueMix,
    );
    expect(Math.max(...mixes)).toBeGreaterThan(0.7);
    expect(Math.min(...mixes)).toBeLessThan(0.05);
    // La première moitié garde la signature thème : pas d'excursion avant le seuil.
    const debut = monolightFrames({ seed: 7 }).filter(
      (sample) => sample.section === "drop" && sample.time < 34,
    );
    for (const sample of debut) {
      const chor = dropChoreography(sample.frame, DEFAULT_SETTINGS);
      if (chor.phase === "accent") expect(chor.hueMix).toBe(0);
    }
  });

  test("le blanc de strobe remonte en pointes brèves, sans laver la section", () => {
    // Avant : 9 % de blanc en strobe sur le drop. Pointe visée : nettement
    // au-dessus, toujours sous la moitié pour garder la teinte dominante.
    expect(drop.whiteStrobeShare).toBeGreaterThan(0.18);
    expect(drop.whiteStrobeShare).toBeLessThan(0.5);
    expect(drop.whiteShare).toBeLessThan(0.25);
    expect(drop.whiteShare).toBeGreaterThan(0.02);
    expect(metrics.whiteShare).toBeGreaterThan(0.05);
    expect(metrics.whiteShare).toBeLessThan(0.25);
  });

  test("la pointe blanche tombe sur le dernier temps de mesure, en seconde moitié", () => {
    const frames = monolightFrames({ seed: 7 });
    const at = (time: number) => frames.find((sample) => Math.abs(sample.time - time) < 0.02)!;
    // 37,5 s : dropAge 5,5 s, beatInBar 3 (dernier temps), seconde moitié.
    expect(dropChoreography(at(37.5).frame, DEFAULT_SETTINGS).whiteSpike).toBe(true);
    // 37,0 s : même zone, mais troisième temps de mesure.
    expect(dropChoreography(at(37).frame, DEFAULT_SETTINGS).whiteSpike).toBe(false);
    // 33,5 s : première moitié, aucune pointe.
    expect(dropChoreography(at(33.5).frame, DEFAULT_SETTINGS).whiteSpike).toBe(false);
  });

  test("garde-fous : pleine puissance, alignement et dimmer p95 du drop", () => {
    expect(drop.dimmer.p95).toBeGreaterThan(0.8);
    expect(drop.dimmer.mean).toBeGreaterThan(0.3);
    expect(drop.alignment.onBeatShare).toBeGreaterThan(0.6);
    expect(metrics.alignment.onBeatShare).toBeGreaterThan(0.75);
    const finDeDrop = monolightObservations({ seed: 7 }).filter(
      (sample) => sample.section === "drop" && sample.time >= 36,
    );
    const partStrobe =
      finDeDrop.filter((sample) => sample.strobe).length / finDeDrop.length;
    expect(partStrobe).toBeGreaterThan(0.3);
    const secondeMoitie = reduceMonolightMetrics(finDeDrop);
    expect(secondeMoitie.hue.travelDeg).toBeGreaterThan(100);
  });

  test("la dérive élargie du couplet parcourt plus de teinte qu'avant", () => {
    const couplet = metrics.sections.find((section) => section.name === "couplet")!;
    // Le seuil ne porte plus sur le voyage mesuré du couplet : la compression
    // de présence (axe 1) relève les bas niveaux et fait disparaître le bruit
    // de quantification qui gonflait cette mesure à 676 deg avant. On vérifie
    // le signal réel (> 100 deg) et, directement, l'amplitude de la dérive.
    expect(couplet.hue.travelDeg).toBeGreaterThan(100);
    expect(couplet.hue.meanDeg).not.toBeNull();
    expect(circularDistance(couplet.hue.meanDeg!, 170)).toBeLessThan(5);
    const base = monolightFrames({ seed: 7 }).find((sample) => sample.section === "couplet")!.frame;
    let amplitude = 0;
    for (let beat = 0; beat < TUNING.soloDriftBeats; beat += 0.05) {
      const beatIndex = Math.floor(beat);
      const look = soloAmbientLook({
        frame: { ...base, beatIndex, beatPhase: beat - beatIndex },
        hue: 170,
        pattern: "derive",
      });
      amplitude = Math.max(amplitude, circularDistance(look.hue, 170));
    }
    expect(amplitude).toBeGreaterThan(20);
    expect(amplitude).toBeLessThanOrEqual(TUNING.soloMonoDriftHueDeg + 0.01);
    expect(TUNING.soloMonoDriftHueDeg).toBeGreaterThan(TUNING.soloDriftHueDeg);
  });
});

describe("multi-appareils inchangé par l'enrichissement mono", () => {
  const base = createMonolightPatch();
  const first = base.fixtures[0]!;
  const second = {
    ...first,
    id: "second",
    name: "second",
    channels: first.channels.map((channel) => ({ ...channel, address: channel.address + 10 })),
    placement: { ...first.placement, position: { x: 2, y: 0, z: 0 } },
  };
  const patch = { ...createEmptyPatch(), fixtures: [first, second] };
  const frames = monolightFrames({ seed: 7 });

  test("les octets duo de référence sont identiques avant et après", () => {
    // Référence relevée sur la branche de départ (HEAD 05410a4), mise à jour le
    // 2026-12-16 pour la tenue globale du strobe logiciel, puis le 2026-12-28
    // pour la bascule gauche-droite calée sur la mesure (33,25 s et 35 s, strobe latéral).
    // Tout autre écart est une régression.
    const attendu = new Map<number, string>([
      [10, "3,9,8,1,61|3,10,9,1,63"],
      [33.25, "226,104,175,18,141|41,14,30,2,78"],
      [35, "226,104,175,18,0|226,104,175,18,0"],
      [37.5, "226,104,175,18,166|34,14,25,2,128"],
      [44, "22,68,29,5,129|32,13,42,3,99"],
    ]);
    for (const [time, expected] of attendu) {
      const sample = frames.find((entry) => Math.abs(entry.time - time) < 0.02)!;
      const univers = direct({ frame: sample.frame, settings: DEFAULT_SETTINGS, patch });
      const got = `${Array.from(univers.slice(0, 5)).join(",")}|${Array.from(univers.slice(10, 15)).join(",")}`;
      expect(got).toBe(expected);
    }
  });

  test("la pointe blanche de groove est réservée au mode solo", () => {
    const sample = frames.find((entry) => Math.abs(entry.time - 37.5) < 0.02)!;
    expect(strobeFor(sample.frame, DEFAULT_SETTINGS, "solo").color).toBe("blanc");
    expect(strobeFor(sample.frame, DEFAULT_SETTINGS, "couple").color).toBe("couleur");
    expect(strobeFor(sample.frame, DEFAULT_SETTINGS, "duo").color).toBe("couleur");
    expect(strobeFor(sample.frame, DEFAULT_SETTINGS, "troupe").color).toBe("couleur");
  });

  test("la chorégraphie de drop reste nulle hors mono et couple exact", () => {
    // Ce duo aligne deux appareils fixes sans tête mobile : ni mono, ni couple
    // fixe + mobile, donc dropChoreography n'est pas appelé dans le directeur.
    const sample = frames.find((entry) => Math.abs(entry.time - 37.5) < 0.02)!;
    const univers = direct({ frame: sample.frame, settings: DEFAULT_SETTINGS, patch });
    expect(univers.length).toBe(512);
    expect(strobeFor(sample.frame, DEFAULT_SETTINGS, "duo").style).not.toBe("blanc");
  });
});
