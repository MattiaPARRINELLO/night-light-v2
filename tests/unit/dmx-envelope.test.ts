/**
 * Tests des enveloppes attaque/décroissance du directeur DMX.
 *
 * Une enveloppe remplace un gain instantané : elle doit monter, redescendre,
 * s'éteindre hors de sa fenêtre et rester une fonction pure de l'âge.
 */

import { describe, expect, test } from "bun:test";

import { envelopeAt } from "../../src/core/dmx/envelope";

const SHAPE = { attackSec: 0.1, decaySec: 1 };

describe("envelopeAt", () => {
  test("le premier échantillon est déjà au sommet", () => {
    expect(envelopeAt(0, SHAPE)).toBe(1);
    expect(envelopeAt(0.05, SHAPE)).toBe(1);
    expect(envelopeAt(0.1, SHAPE)).toBe(1);
  });

  test("décroît de façon monotone après l'attaque", () => {
    let precedent = envelopeAt(0.1, SHAPE);

    for (let age = 0.11; age < 1.2; age += 0.05) {
      const valeur = envelopeAt(age, SHAPE);
      expect(valeur).toBeLessThanOrEqual(precedent);
      precedent = valeur;
    }

    expect(precedent).toBe(0);
  });

  test("vaut zéro hors de sa fenêtre, y compris pour un âge invalide", () => {
    expect(envelopeAt(-0.01, SHAPE)).toBe(0);
    expect(envelopeAt(1.1, SHAPE)).toBe(0);
    expect(envelopeAt(Infinity, SHAPE)).toBe(0);
    expect(envelopeAt(Number.NaN, SHAPE)).toBe(0);
  });

  test("une attaque nulle allume immédiatement", () => {
    const shape = { attackSec: 0, decaySec: 1 };

    expect(envelopeAt(0, shape)).toBeCloseTo(1, 6);
    expect(envelopeAt(0.5, shape)).toBeGreaterThan(0);
  });

  test("une descente nulle referme la fenêtre immédiatement", () => {
    const shape = { attackSec: 0, decaySec: 0 };

    expect(envelopeAt(0, shape)).toBe(0);
    expect(envelopeAt(0.01, shape)).toBe(0);
    expect(envelopeAt(0, { attackSec: 0.02, decaySec: 0 })).toBe(1);
  });

  test("deux appels de même âge donnent la même valeur", () => {
    expect(envelopeAt(0.3, SHAPE)).toBe(envelopeAt(0.3, SHAPE));
  });
});
