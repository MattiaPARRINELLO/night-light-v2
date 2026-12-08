#!/usr/bin/env node
/**
 * Vérifie qu'aucun secret ni chemin personnel ne fuit dans un artefact publié.
 *
 *   bun run check:artifacts                 # dist/ et packaging/dist/
 *   bun run check:artifacts dist            # un dossier précis
 *
 * Ne compare que des motifs, jamais une valeur : un secret trouvé est signalé
 * par son étiquette et son fichier, pas recopié dans la sortie de CI.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const DEFAUT = ["dist", "packaging/dist"];
// Un fichier plus gros est ignoré : les binaires PyInstaller dépassent vite
// cette taille, et un secret en clair n'y serait pas exploitable de toute façon.
const TAILLE_MAX = 64 * 1024 * 1024;

const racine = process.cwd();
const cibles = process.argv.slice(2);
const dossiers = (cibles.length > 0 ? cibles : DEFAUT).map((chemin) => resolve(racine, chemin));

const motifs = [];
for (const [nom, variable] of [
  ["cookie Deezer (DEEZER_ARL)", "DEEZER_ARL"],
  ["clé Groq (GROQ_API_KEY)", "GROQ_API_KEY"],
  ["jeton télécommande (NIGHTLIGHT_REMOTE_TOKEN)", "NIGHTLIGHT_REMOTE_TOKEN"],
]) {
  const valeur = process.env[variable];
  if (valeur !== undefined && valeur.trim().length >= 8) {
    motifs.push({ nom, texte: valeur.trim() });
  }
}
motifs.push(
  { nom: "clé Groq", motif: /\bgsk_[A-Za-z0-9]{20,}/ },
  { nom: "clé privée", motif: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { nom: "jeton GitHub", motif: /\b(?:ghp|gho|ghs|ghu)_[A-Za-z0-9]{30,}/ },
  { nom: "jeton AWS", motif: /\bAKIA[0-9A-Z]{16}\b/ },
);
// Le dossier personnel d'un runner CI n'est pas un chemin personnel : les
// bibliothèques compilées y laissent le chemin de build, et le signaler
// rendrait la CI rouge sur macOS et Windows pour rien.
const CHEMIN_RUNNER = /^(?:\/(?:home|Users)\/runner|\/root|[A-Za-z]:\\Users\\runneradmin)$/i;
// L'exception ne vaut que sur un runner GitHub : un développeur dont le home
// s'appelle /home/runner doit quand même voir son chemin personnel signalé.
const surRunner = process.env.GITHUB_ACTIONS === "true";
const dossierPersonnel = homedir();
const homeEstRunner = surRunner && CHEMIN_RUNNER.test(dossierPersonnel);
if (dossierPersonnel.length > 3 && !homeEstRunner) {
  motifs.push({ nom: "chemin personnel", texte: dossierPersonnel });
}

function fichiers(dossier) {
  const trouves = [];
  for (const entree of readdirSync(dossier, { withFileTypes: true })) {
    const chemin = join(dossier, entree.name);
    if (entree.isDirectory()) {
      trouves.push(...fichiers(chemin));
    } else if (entree.isFile()) {
      trouves.push(chemin);
    }
  }
  return trouves;
}

function contient(chemin, motif) {
  const taille = statSync(chemin).size;
  if (taille === 0 || taille > TAILLE_MAX) return false;
  const contenu = readFileSync(chemin).toString("latin1");
  if (motif.motif !== undefined) return motif.motif.test(contenu);
  return contenu.includes(motif.texte);
}

const fuites = [];
let inspectes = 0;
let absents = 0;
for (const dossier of dossiers) {
  if (!existsSync(dossier)) {
    absents += 1;
    continue;
  }
  for (const fichier of fichiers(dossier)) {
    inspectes += 1;
    for (const motif of motifs) {
      if (contient(fichier, motif)) {
        fuites.push(`${motif.nom} dans ${fichier}`);
      }
    }
  }
}

for (const fuite of fuites) process.stderr.write(`FUITE : ${fuite}\n`);
process.stdout.write(
  `Artefacts : ${inspectes} fichier(s) inspecté(s), ${absents} dossier(s) absent(s), ` +
    `${fuites.length} fuite(s).\n`,
);
process.exit(fuites.length === 0 ? 0 : 1);
