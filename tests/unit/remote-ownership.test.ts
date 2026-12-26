import { describe, expect, test } from "bun:test";
import { isOwnQueueEntry } from "../../src/remote/player";

describe("propriété d'un morceau sur la télécommande", () => {
  test("sans marqueur serveur, repli sur le pseudo sans récursion", () => {
    expect(isOwnQueueEntry({ addedBy: "Léa" }, "", "léa")).toBe(true);
    expect(isOwnQueueEntry({ addedBy: "Léa" }, "", "Paul")).toBe(false);
  });

  test("le marqueur serveur prime quand les deux côtés en ont un", () => {
    expect(isOwnQueueEntry({ ownerTag: "abc123", addedBy: "Léa" }, "abc123", "")).toBe(true);
    expect(isOwnQueueEntry({ ownerTag: "abc123", addedBy: "Léa" }, "autre", "Léa")).toBe(false);
  });

  test("sans marqueur côté morceau, le repli reste sur le pseudo", () => {
    expect(isOwnQueueEntry({ addedBy: "Léa" }, "abc123", "Léa")).toBe(true);
    expect(isOwnQueueEntry({ addedBy: "" }, "abc123", "Léa")).toBe(false);
  });

  test("un pseudo vide n'est jamais propriétaire", () => {
    expect(isOwnQueueEntry({ addedBy: "   " }, "", " ")).toBe(false);
  });
});
