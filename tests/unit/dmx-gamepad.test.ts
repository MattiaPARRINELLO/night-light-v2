import { describe, expect, test } from "bun:test";

import {
  applyGamepadSticks,
  gamepadAxisCurve,
  GAMEPAD_DEADZONE,
} from "../../src/dmx/gamepad";

const CENTER = { x: 0, y: 0 };

function values(pan = 128, tilt = 128, panFine = 0, tiltFine = 0) {
  return { pan, tilt, panFine, tiltFine };
}

describe("courbe de stick", () => {
  test("ignore la zone morte autour du centre", () => {
    expect(gamepadAxisCurve(0)).toBe(0);
    expect(gamepadAxisCurve(GAMEPAD_DEADZONE)).toBe(0);
    expect(gamepadAxisCurve(-GAMEPAD_DEADZONE)).toBe(0);
  });

  test("sort progressivement de la zone morte et sature à 1", () => {
    const small = gamepadAxisCurve(0.2);
    const big = gamepadAxisCurve(0.9);
    expect(small).toBeGreaterThan(0);
    expect(big).toBeGreaterThan(small);
    expect(gamepadAxisCurve(1)).toBeCloseTo(1, 6);
    expect(gamepadAxisCurve(-1)).toBeCloseTo(-1, 6);
  });
});

describe("pilotage du calibrage à la manette", () => {
  test("le stick gauche déplace pan et tilt dans le bon sens", () => {
    const moved = applyGamepadSticks({
      values: values(),
      left: { x: 1, y: -1 },
      right: CENTER,
      hasPanFine: false,
      hasTiltFine: false,
      dtSec: 0.5,
    });
    expect(moved.pan).toBeGreaterThan(128);
    expect(moved.tilt).toBeGreaterThan(128);
  });

  test("le stick gauche opposé fait baisser pan et tilt", () => {
    const moved = applyGamepadSticks({
      values: values(),
      left: { x: -1, y: 1 },
      right: CENTER,
      hasPanFine: false,
      hasTiltFine: false,
      dtSec: 0.5,
    });
    expect(moved.pan).toBeLessThan(128);
    expect(moved.tilt).toBeLessThan(128);
  });

  test("le stick droit règle les canaux fins quand ils existent", () => {
    const moved = applyGamepadSticks({
      values: values(),
      left: CENTER,
      right: { x: 1, y: -1 },
      hasPanFine: true,
      hasTiltFine: true,
      dtSec: 0.5,
    });
    expect(moved.panFine).toBeGreaterThan(0);
    expect(moved.tiltFine).toBeGreaterThan(0);
    expect(moved.pan).toBe(128);
    expect(moved.tilt).toBe(128);
  });

  test("sans canal fin, le stick droit règle lentement les gros canaux", () => {
    const coarse = applyGamepadSticks({
      values: values(),
      left: { x: 1, y: 0 },
      right: CENTER,
      hasPanFine: false,
      hasTiltFine: false,
      dtSec: 0.5,
    });
    const slow = applyGamepadSticks({
      values: values(),
      left: CENTER,
      right: { x: 1, y: 0 },
      hasPanFine: false,
      hasTiltFine: false,
      dtSec: 0.5,
    });
    expect(slow.pan).toBeGreaterThan(128);
    expect(slow.pan - 128).toBeLessThan(coarse.pan - 128);
  });

  test("les valeurs restent entières et bornées entre 0 et 255", () => {
    const high = applyGamepadSticks({
      values: values(250, 250, 250, 250),
      left: { x: 1, y: -1 },
      right: { x: 1, y: -1 },
      hasPanFine: true,
      hasTiltFine: true,
      dtSec: 10,
    });
    const low = applyGamepadSticks({
      values: values(5, 5, 5, 5),
      left: { x: -1, y: 1 },
      right: { x: -1, y: 1 },
      hasPanFine: true,
      hasTiltFine: true,
      dtSec: 10,
    });
    expect(high).toEqual({ pan: 255, tilt: 255, panFine: 255, tiltFine: 255 });
    expect(low).toEqual({ pan: 0, tilt: 0, panFine: 0, tiltFine: 0 });
  });

  test("une durée nulle ne change rien", () => {
    const before = values(10, 20, 30, 40);
    expect(
      applyGamepadSticks({
        values: before,
        left: { x: 1, y: 1 },
        right: { x: 1, y: 1 },
        hasPanFine: true,
        hasTiltFine: true,
        dtSec: 0,
      }),
    ).toEqual(before);
  });
});
