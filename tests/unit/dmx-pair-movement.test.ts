/**
 * Mouvement angulaire de la tête mobile du couple fixe + mobile.
 *
 * Le wash latéral du couple ne doit plus sauter entre le zéro mécanique et
 * l'écran : pan borné dans une plage intérieure continue, 25 à 40 degrés réels
 * sur la timeline, levée de tilt amplifiée pendant la montée, sans traverser
 * le zéro ni le repli de tour. Les autres shows restent couverts par les
 * témoins figés (`dmx-witnesses`, `dmx-pair-witnesses`).
 */

import { describe, expect, test } from "bun:test";

import { direct } from "../../src/core/dmx/director";
import {
  MONOLIGHT_BEAT_SEC,
  monolightFrames,
  type MonolightFrameSample,
} from "../../src/core/dmx/monolight";
import { pairMovementPoint } from "../../src/core/dmx/movements";
import { createEmptyPatch } from "../../src/core/dmx/patch";
import { instantiateTemplate, TEMPLATES } from "../../src/core/dmx/templates";
import { TUNING } from "../../src/core/dmx/tuning";
import type { Fixture, Patch } from "../../src/core/dmx/types";
import { DEFAULT_SETTINGS } from "../../src/types";

const FRAMES = monolightFrames({ seed: 7 });
const PAN_RANGE = 540;

function pairPatch(mobileX = 5, mobileZeroDeg = -90, panRangeDeg = PAN_RANGE): Patch {
  const par = instantiateTemplate(TEMPLATES[0]!, 1, "par-fixe");
  par.placement.position = { x: -mobileX, y: 0, z: 3.5 };
  par.placement.orientation = {
    panZeroDeg: 0,
    tiltZeroDeg: 13.8,
    panRangeDeg,
    tiltRangeDeg: 180,
  };
  par.role = "ambiance";
  const wash = instantiateTemplate(TEMPLATES[1]!, 5, "wash-mobile");
  wash.placement.position = { x: mobileX, y: 0, z: 0 };
  wash.placement.orientation = {
    panZeroDeg: mobileZeroDeg,
    tiltZeroDeg: 16.7,
    panRangeDeg,
    tiltRangeDeg: 180,
  };
  return { ...createEmptyPatch(), fixtures: [par, wash] };
}

function rawChannel(univers: Uint8Array, fixture: Fixture, fn: string): number {
  const slot = fixture.channels.find((channel) => channel.fn === fn);
  return slot === undefined ? 0 : (univers[slot.address - 1] ?? 0);
}

function panDegrees(univers: Uint8Array, mobile: Fixture): number {
  return (rawChannel(univers, mobile, "pan") / 255) * PAN_RANGE;
}

function tiltDegrees(univers: Uint8Array, mobile: Fixture): number {
  return (rawChannel(univers, mobile, "tilt") / 255) * 180;
}

function percentile(values: readonly number[], ratio: number): number {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.floor(ratio * sorted.length))] ?? 0;
}

interface PanSample {
  time: number;
  section: string;
  rawPan: number;
  panDeg: number;
  tiltDeg: number;
  build: number;
}

function tracePan(patch: Patch, frames: readonly MonolightFrameSample[] = FRAMES): PanSample[] {
  const mobile = patch.fixtures[1]!;
  return frames.map((sample) => {
    const univers = direct({
      frame: sample.frame,
      settings: DEFAULT_SETTINGS,
      patch,
    });
    return {
      time: sample.time,
      section: sample.section,
      rawPan: rawChannel(univers, mobile, "pan"),
      panDeg: panDegrees(univers, mobile),
      tiltDeg: tiltDegrees(univers, mobile),
      build: sample.frame.build,
    };
  });
}

describe("couple fixe + mobile : mouvement borné de la tête mobile", () => {
  test("le pan réel couvre 25 à 40 degrés sans sortir de la plage intérieure", () => {
    const patch = pairPatch();
    const samples = tracePan(patch);
    const pans = samples.map((sample) => sample.panDeg);
    const span = percentile(pans, 0.95) - percentile(pans, 0.05);
    const distinct = new Set(samples.map((sample) => sample.rawPan));

    const floorRaw = (TUNING.pairMovePanFloorDeg / PAN_RANGE) * 255;
    const ceilRaw = (TUNING.pairMovePanCeilDeg / PAN_RANGE) * 255;
    expect(span).toBeGreaterThanOrEqual(25);
    expect(span).toBeLessThanOrEqual(40);
    expect(distinct.size).toBeGreaterThanOrEqual(8);
    for (const sample of samples) {
      // Plage intérieure : ni le zéro mécanique (raw 0) ni le repli de tour
      // (raw 170 pour 360 degrés sur une course de 540).
      expect(sample.rawPan).toBeGreaterThanOrEqual(Math.ceil(floorRaw));
      expect(sample.rawPan).toBeLessThanOrEqual(Math.floor(ceilRaw));
    }
  });

  test("le pan reste continu sur toute la timeline, sans saut ni traversée du zéro", () => {
    for (const patch of [pairPatch(5, -90), pairPatch(0, -90), pairPatch(-5, 90)]) {
      const samples = tracePan(patch);
      let previous: number | null = null;
      for (const sample of samples) {
        if (previous !== null) {
          expect(Math.abs(sample.rawPan - previous)).toBeLessThanOrEqual(1);
        }
        previous = sample.rawPan;
      }
    }
  });

  test("la vitesse pan reste sous la limite moteur sur toute la timeline", () => {
    for (const patch of [pairPatch(5, -90), pairPatch(0, -90), pairPatch(-5, 90)]) {
      const samples = tracePan(patch);
      let maxSpeedDegPerSec = 0;
      for (let index = 1; index < samples.length; index += 1) {
        const previous = samples[index - 1]!;
        const current = samples[index]!;
        const dtSec = current.time - previous.time;
        expect(dtSec).toBeGreaterThan(0);
        const speedDegPerSec = Math.abs(current.panDeg - previous.panDeg) / dtSec;
        maxSpeedDegPerSec = Math.max(maxSpeedDegPerSec, speedDegPerSec);
      }
      expect(maxSpeedDegPerSec).toBeGreaterThan(0);
      expect(maxSpeedDegPerSec).toBeLessThanOrEqual(TUNING.panMaxSpeedDegPerSec);
    }
  });

  test("le pan traverse chaque frontière de section sans saut, drop compris", () => {
    const patch = pairPatch();
    const samples = tracePan(patch);
    const boundaries = samples
      .map((sample, index) =>
        index > 0 && sample.section !== samples[index - 1]!.section ? index : -1,
      )
      .filter((index) => index >= 0);
    expect(boundaries.length).toBeGreaterThanOrEqual(4);

    for (const boundary of boundaries) {
      const start = Math.max(1, boundary - 2);
      const end = Math.min(samples.length, boundary + 3);
      for (let index = start; index < end; index += 1) {
        const previous = samples[index - 1]!;
        const current = samples[index]!;
        const dtSec = current.time - previous.time;
        expect(Math.abs(current.rawPan - previous.rawPan)).toBeLessThanOrEqual(1);
        expect(Math.abs(current.panDeg - previous.panDeg) / dtSec).toBeLessThanOrEqual(
          TUNING.panMaxSpeedDegPerSec,
        );
      }
    }

    // En fin de montée, le pan est déjà sur le balayage écran : un cycle complet
    // se déroule avant le drop et l'entrée de drop ne fait que prolonger le pas.
    const dropIndex = samples.findIndex((sample) => sample.section === "drop");
    expect(dropIndex).toBeGreaterThan(0);
    const dtSec = samples[1]!.time - samples[0]!.time;
    const cycleFrames = Math.round((TUNING.pairMoveCycleBeats * MONOLIGHT_BEAT_SEC) / dtSec);
    const lateBuild = samples.slice(Math.max(0, dropIndex - cycleFrames), dropIndex);
    expect(lateBuild.length).toBeGreaterThan(0);
    expect(new Set(lateBuild.map((sample) => sample.rawPan)).size).toBeGreaterThanOrEqual(8);
    const dropEntry = samples.slice(dropIndex - 1, Math.min(samples.length, dropIndex + 8));
    const floorRaw = (TUNING.pairMovePanFloorDeg / PAN_RANGE) * 255;
    const ceilRaw = (TUNING.pairMovePanCeilDeg / PAN_RANGE) * 255;
    for (const sample of dropEntry) {
      expect(sample.rawPan).toBeGreaterThanOrEqual(Math.ceil(floorRaw));
      expect(sample.rawPan).toBeLessThanOrEqual(Math.floor(ceilRaw));
    }
  });

  test("le repli reste intérieur quand les bords d'écran traversent le zéro", () => {
    const centered = tracePan(pairPatch(0, -90));
    const floorRaw = (TUNING.pairMovePanFloorDeg / PAN_RANGE) * 255;
    const ceilRaw = (TUNING.pairMovePanCeilDeg / PAN_RANGE) * 255;
    for (const sample of centered) {
      expect(sample.rawPan).toBeGreaterThanOrEqual(Math.ceil(floorRaw));
      expect(sample.rawPan).toBeLessThanOrEqual(Math.floor(ceilRaw));
    }
    const pans = centered.map((sample) => sample.panDeg);
    expect(percentile(pans, 0.95) - percentile(pans, 0.05)).toBeGreaterThanOrEqual(25);
  });

  test("la levée de tilt est amplifiée pendant la montée", () => {
    const patch = pairPatch();
    const samples = tracePan(patch);
    const montee = samples.filter((sample) => sample.section === "montee");
    const atBuildOne = montee.filter((sample) => sample.build > 0.98);
    const atCalm = montee.filter((sample) => sample.build < 0.02);
    expect(atBuildOne.length).toBeGreaterThan(0);
    expect(atCalm.length).toBeGreaterThan(0);
    const lift = atBuildOne[0]!.tiltDeg - atCalm[0]!.tiltDeg;
    expect(lift).toBeGreaterThan(TUNING.tiltLiftDeg + TUNING.pairMoveTiltLiftDeg - 2);
    const tilts = montee.map((sample) => sample.tiltDeg);
    expect(percentile(tilts, 0.95) - percentile(tilts, 0.05)).toBeGreaterThan(25);
  });

  test("une course de 180 degrés reste dans sa plage mécanique sans inversion DMX", () => {
    const patch = pairPatch(0, -90, 180);
    const samples = tracePan(patch);
    let previous: number | null = null;
    for (const sample of samples) {
      expect(sample.rawPan).toBeGreaterThan(0);
      expect(sample.rawPan).toBeLessThan(255);
      if (previous !== null) {
        expect(Math.abs(sample.rawPan - previous)).toBeLessThanOrEqual(4);
      }
      previous = sample.rawPan;
    }
    expect(new Set(samples.map((sample) => sample.rawPan)).size).toBeGreaterThan(8);
  });

  test("une course trop courte rend la main au planificateur existant", () => {
    const screen = createEmptyPatch().screen;
    const incompatible = pairMovementPoint({
      position: { x: 5, y: 0, z: 0 },
      panZeroDeg: -90,
      panRangeDeg: 120,
      screen,
      beatIndex: 0,
      beatPhase: 0,
    });
    expect(incompatible).toBeNull();
    const wide = pairPatch(5, -90, 540);
    const compatible = pairMovementPoint({
      position: wide.fixtures[1]!.placement.position,
      panZeroDeg: -90,
      panRangeDeg: 540,
      screen,
      beatIndex: 0,
      beatPhase: 0,
    });
    expect(compatible).not.toBeNull();
  });

  test("le mouvement du couple reste une fonction pure du temps musical", () => {
    const patch = pairPatch();
    const sample = FRAMES.find((entry) => Math.abs(entry.time - 28) < 0.02)!;
    const first = direct({ frame: sample.frame, settings: DEFAULT_SETTINGS, patch });
    const second = direct({ frame: sample.frame, settings: DEFAULT_SETTINGS, patch });
    expect([...first]).toEqual([...second]);
  });
});
