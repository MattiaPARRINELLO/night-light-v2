# Confidentialité

Night Light fonctionne sur ta machine. Aucun fichier audio n'est envoyé ailleurs sans action explicite de ta part.

## Ce qui reste local

- Le fichier audio déposé ou récupéré est analysé localement.
- Les données d'analyse sont conservées en mémoire pour le rejeu.
- Le cache audio reste dans le répertoire de cache de ton OS.

## Ce qui sort de la machine (optionnel)

- Recherche de titre : Deezer (si tu utilises la récupération).
- Paroles : LRCLIB (si activé). Pour un fichier de la bibliothèque locale, seuls
  le titre, l'artiste et la durée partent, jamais l'audio.
- Transcription : si tu fournis une clé Groq, l'audio du morceau est envoyé à l'API Groq pour transcription (Whisper hébergé). Sinon, transcription locale avec Whisper.
- Télémétrie : aucune par défaut. Si tu actives l'opt-in anonyme, aucune donnée personnelle, chemin ni titre de morceau n'est envoyé.

## Télémétrie

Désactivée par défaut. L'opt-in anonyme est documenté, désactivable à tout moment, et ne collecte jamais de chemins ni de titres de morceaux.

## Contact

Pour toute question sur la confidentialité, ouvrir une issue sur le dépôt.