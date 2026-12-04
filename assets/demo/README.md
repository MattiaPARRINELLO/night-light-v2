# Morceau de démonstration

Dépose ici un morceau audio (`.mp3`, `.wav`, `.flac`, `.m4a`, `.ogg`) pour que
l'assistant de premier lancement et le bouton « Écouter la démo » fonctionnent
sans configuration.

Le premier fichier audio trouvé est servi par `GET /api/demo`. Le chemin peut
aussi être forcé par `NIGHTLIGHT_DEMO=/chemin/vers/morceau.mp3`.

Les fichiers audio de ce dossier ne sont pas versionnés : le morceau choisi
reste sur la machine qui fait la soirée.
