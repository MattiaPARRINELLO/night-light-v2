/**
 * Tests de la lecture de la toile du show dans l'iframe (issue #161).
 *
 * Le cas important est la toile d'une autre fenêtre : elle n'est pas
 * `instanceof HTMLCanvasElement` dans la fenêtre hôte, donc la reconnaissance
 * doit se faire par le nom de balise.
 */

import { describe, expect, test } from "bun:test";

import { asShowCanvas } from "../../src/dmx/show-source";

describe("asShowCanvas", () => {
  test("accepte une toile d'une autre fenêtre par son nom de balise", () => {
    const toiles = { tagName: "CANVAS" } as unknown as Element;

    expect(asShowCanvas(toiles)).toBe(toiles as unknown as HTMLCanvasElement);
  });

  test("refuse un autre élément et les valeurs absentes", () => {
    expect(asShowCanvas({ tagName: "DIV" } as unknown as Element)).toBeNull();
    expect(asShowCanvas(null)).toBeNull();
    expect(asShowCanvas(undefined)).toBeNull();
  });
});
