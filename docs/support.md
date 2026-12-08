# Support

Night Light est un projet personnel distribué sous licence MIT. Le support est
fourni au mieux, sans engagement de délai.

## Avant d'ouvrir une issue

1. Lis la [`FAQ`](faq.md) : les problèmes courants y ont une réponse.
2. Ouvre la page `/diagnostic` et clique sur **Copier le diagnostic**.
3. Note les étapes exactes qui ont mené au problème.

## Ce qu'un bon rapport contient

- **Version de Night Light** : affichée sur `/diagnostic` et dans
  `GET /api/health`.
- **OS et version** : Windows 11, Ubuntu 24.04, macOS 15, etc.
- **Navigateur et version** : Chrome, Firefox, Safari, et le numéro.
- **Étapes de reproduction** : ce que tu as fait, dans l'ordre.
- **Résultat attendu et résultat obtenu**.
- **Diagnostic copié** : le texte du bouton **Copier le diagnostic**. Il ne
  contient ni jeton, ni cookie, ni nom d'utilisateur complet.
- **Format audio** si le problème concerne un morceau (MP3, WAV, M4A…), sans
  joindre le fichier lui-même.
- **Sortie de la console** si utile : les lignes sont catégorisées (`live`,
  `capture`, `analyse`, `sync`, `show`, `ERREUR`). Copie les lignes autour de
  l'erreur, pas toute la session.

Utilise le modèle d'issue « Rapport de bug » : il demande déjà ces champs.

## Où trouver les logs

- **Navigateur** : `F12` puis l'onglet Console. Les messages sont horodatés et
  catégorisés.
- **Overlay à l'écran** : touche `D` sur l'écran de show.
- **Serveur** : relance avec `python -m server --log-level debug` pour obtenir
  plus de détail, puis copie les dernières lignes du terminal.
- **Diagnostic** : `/diagnostic` rassemble version, plateforme, outils, dossiers
  et backends dans un seul rapport copiable.

## Signalement de sécurité

Pour une faille de sécurité, ne publie pas de détail exploitable dans une issue
publique. Suis la procédure de [`SECURITY.md`](../SECURITY.md) : issue privée ou
contact direct du mainteneur, puis divulgation après correction.

## Politique de version et de compatibilité

- Le projet suit [SemVer](https://semver.org/lang/fr/) : `MAJEUR.MINEUR.CORRECTIF`.
  Les évolutions notables sont dans le [`CHANGELOG.md`](../CHANGELOG.md), en
  langage lisible et pas seulement en liste de commits.
- Une version majeure peut changer le format des réglages ou du patch DMX. Les
  migrations sont alors documentées dans le CHANGELOG.
- Seule la dernière version mineure est supportée. Les rapports sur une version
  plus ancienne sont bienvenus, mais peuvent être clos si le problème est déjà
  corrigé.
- Aucune version LTS n'est maintenue.
- Les binaires ne sont pas signés en v1 : un avertissement antivirus ou
  Gatekeeper est attendu et documenté dans la
  [checklist de release](release-checklist.md).

## Réponses types

- **« Le diagnostic dit ffmpeg introuvable »** : installe ffmpeg, relance le
  serveur, réessaie le fichier. Le reste de l'application fonctionne sans.
- **« Le lecteur n'est pas détecté »** : vérifie le backend de la plateforme
  (MPRIS sous Linux, SMTC sous Windows, aucun sous macOS), puis joins le
  diagnostic.
- **« Le format est refusé »** : convertis en WAV ou MP3, ou installe ffmpeg
  pour M4A/AAC. Vérifie aussi les limites de taille et de durée.
- **« Écran noir »** : vérifie le blackout, le mode réduit et le mode sans
  flashs avant de conclure à un bug.
