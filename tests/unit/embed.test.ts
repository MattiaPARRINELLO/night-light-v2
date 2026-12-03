/**
 * Tests du marqueur d'intégration de la page show (issue #160).
 *
 * Le marqueur est ce qui coupe le son de l'iframe du setup DMX : un faux
 * positif ou un faux négatif changerait le comportement de la page show seule.
 */

import { describe, expect, test } from "bun:test";

import { isEmbedded } from "../../src/browser/embed";

describe("mode intégration du show", () => {
  test("reconnaît embed=1", () => {
    expect(isEmbedded("?embed=1")).toBe(true);
  });

  test("reste inactif sans marqueur", () => {
    expect(isEmbedded("")).toBe(false);
    expect(isEmbedded("?foo=bar")).toBe(false);
  });

  test("n'active pas une autre valeur", () => {
    expect(isEmbedded("?embed=0")).toBe(false);
    expect(isEmbedded("?embed=true")).toBe(false);
  });

  test("trouve le marqueur parmi d'autres paramètres", () => {
    expect(isEmbedded("?debug=1&embed=1&latency=0")).toBe(true);
  });
});
