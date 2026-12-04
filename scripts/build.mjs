import { execSync, execFileSync } from "node:child_process";
import { join } from "node:path";

const root = process.cwd();

console.log("== Build front ==");
execSync("bun run build", { stdio: "inherit", cwd: root });

console.log("== Build serveur (PyInstaller) ==");
const distPath = join(root, "packaging", "dist");
execFileSync(
  "uv",
  ["run", "pyinstaller", "packaging/nightlight.spec", "--distpath", distPath, "--noconfirm"],
  { stdio: "inherit", cwd: root }
);

console.log("== Build terminé ==");
console.log(`Binaire : ${distPath}/nightlight/nightlight-server`);