/**
 * Faux lecteur playerctl partagé par les vérifications navigateur.
 *
 * Le serveur lit la commande dans `NIGHTLIGHT_PLAYERCTL` : un interpréteur
 * Python et le script `fake_playerctl.py`, sans script shell ni chmod.
 */

import { join } from "node:path";

import { venvPython } from "../../scripts/python.mjs";

function quote(part) {
  if (!/[\s"]/u.test(part)) return part;
  if (process.platform === "win32") return `"${part}"`;
  return `'${part.replaceAll("'", "'\\''")}'`;
}

export function fakePlayerctlCommand(root) {
  const python = venvPython(root);
  const base = python !== null ? [python] : ["uv", "run", "python"];
  const command = [...base, join(root, "tests", "support", "fake_playerctl.py")];
  return command.map(quote).join(" ");
}

export function fakePlayerEnv(root, statePath) {
  return {
    NIGHTLIGHT_PLAYERCTL: fakePlayerctlCommand(root),
    FAKE_PLAYER_STATE: statePath,
  };
}
