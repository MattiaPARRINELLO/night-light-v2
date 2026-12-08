# Checklist de release

Liste des points à vérifier avant chaque diffusion publique. Issue #124.

## Secrets et données

- [ ] Aucun secret personnel dans l'artefact (ARL, clé Groq, token).
- [ ] Aucun chemin absolu de la machine de build.
- [ ] Vérification de l'absence de secrets dans l'artefact (CI).

## Licences et conformité

- [ ] SBOM généré avec syft et livré avec la release.
- [ ] Liste des licences des dépendances Python et JS.
- [ ] ffmpeg : build LGPL, notice et offre de source.
- [ ] Modèles Whisper : licence vérifiée.
- [ ] Polices, images, sons de démonstration : droits vérifiés.
- [ ] Fichier NOTICE présent et à jour.
- [ ] Licence MIT du projet compatible avec tout ce qui est embarqué.

## Fonctionnement

- [ ] Mode par défaut fonctionne sans Deezer, sans Groq et sans Whisper.
- [ ] Premier show en trois actions maximum.
- [ ] Installation en moins de 2 minutes, sans terminal.
- [ ] Démarrage en moins de 5 secondes jusqu'à l'interface.
- [ ] Désinstallation propre.

## Sécurité

- [ ] Bind loopback par défaut, garde-fou ALLOW_NETWORK conservé.
- [ ] Pas de serveur exposé à Internet.
- [ ] Limites de taille, de durée et de chemin vérifiées.
- [ ] Protection cross-origin.

## Vie privée

- [ ] Aucune télémétrie par défaut.
- [ ] Opt-in anonyme documenté et désactivable.
- [ ] Aucun envoi de fichier audio sans action explicite.
- [ ] Politique de confidentialité (PRIVACY.md) alignée avec le code.

## Documentation

- [ ] README mis à jour avec le périmètre public.
- [ ] Guide de démarrage rapide (`docs/guide-utilisateur.md`) à jour.
- [ ] FAQ (`docs/faq.md`) couvre pas de son, pas de lumière, lecteur non
      détecté, format refusé, projecteur trop sombre.
- [ ] Guide projecteur, télécommande et mode LAN à jour.
- [ ] Guide des formats, limites et désinstallation à jour.
- [ ] Notes de version lisibles, pas seulement une liste de commits.
- [ ] Avertissement photosensibilité et réduction des flashs visible.
- [ ] Blackout et arrêt d'urgence accessibles au clavier documentés.
- [ ] Modèle de rapport de bug demande version, OS, étapes et diagnostic.
- [ ] Politique de version et canal de signalement de sécurité à jour.