/**
 * Résolution du Python et des exécutables du venv selon le système.
 *
 * Unix place les binaires dans `.venv/bin`, Windows dans `.venv/Scripts` avec
 * le suffixe `.exe`. Ces helpers évitent de coder un seul des deux chemins.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";

const VENV_DIRS =
  process.platform === "win32" ? ["Scripts", "bin"] : ["bin", "Scripts"];

/** Chemin du Python du venv, ou `null` s'il n'existe pas encore. */
export function venvPython(root) {
  const names = process.platform === "win32" ? ["python.exe", "python"] : ["python", "python.exe"];
  for (const directory of VENV_DIRS) {
    for (const name of names) {
      const candidate = join(root, ".venv", directory, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/** Chemin d'un exécutable installé dans le venv (uvicorn, pytest...). */
export function venvExecutable(root, name) {
  const names =
    process.platform === "win32"
      ? [`${name}.exe`, name]
      : [name, `${name}.exe`];
  for (const directory of VENV_DIRS) {
    for (const candidateName of names) {
      const candidate = join(root, ".venv", directory, candidateName);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/** Commande Python portable : venv s'il existe, sinon `uv run`. */
export function pythonCommand(root) {
  const python = venvPython(root);
  if (python !== null) return { command: python, args: [] };
  return { command: "uv", args: ["run", "python"] };
}
