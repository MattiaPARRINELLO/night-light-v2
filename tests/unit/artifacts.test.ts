import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = join(import.meta.dir, "../../scripts/check-artifacts.mjs");
const dossiers: string[] = [];

function artefact(contenu: string): string {
  const dossier = mkdtempSync(join(tmpdir(), "night-light-artefact-"));
  dossiers.push(dossier);
  writeFileSync(join(dossier, "bundle.js"), contenu);
  return dossier;
}

function inspecter(dossier: string) {
  const resultat = Bun.spawnSync(["bun", script, dossier], {
    env: { ...process.env, DEEZER_ARL: "", GROQ_API_KEY: "", NIGHTLIGHT_REMOTE_TOKEN: "" },
  });
  return {
    code: resultat.exitCode,
    sortie: `${resultat.stdout.toString()}${resultat.stderr.toString()}`,
  };
}

afterEach(() => {
  for (const dossier of dossiers.splice(0)) rmSync(dossier, { recursive: true, force: true });
});

describe("check-artifacts", () => {
  test("laisse passer un artefact propre", () => {
    const resultat = inspecter(artefact("console.log('night light');\n"));
    expect(resultat.code).toBe(0);
  });

  test("refuse une clé Groq sans recopier sa valeur", () => {
    const cle = "gsk_abcdefghijklmnopqrstuvwxyz0123456789";
    const resultat = inspecter(artefact(`const key = "${cle}";\n`));
    expect(resultat.code).toBe(1);
    expect(resultat.sortie).toContain("clé Groq");
    expect(resultat.sortie).not.toContain(cle);
  });

  test("refuse une clé privée", () => {
    const resultat = inspecter(artefact("-----BEGIN PRIVATE KEY-----\nsecret\n"));
    expect(resultat.code).toBe(1);
    expect(resultat.sortie).toContain("clé privée");
  });
});
