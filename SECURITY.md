# Sécurité

## Serveur local

Night Light démarre un serveur local sur le loopback. Il n'a pas d'authentification.

- Bind loopback par défaut. Le garde-fou `ALLOW_NETWORK=1` est requis pour écouter sur une autre adresse.
- Ne jamais exposer le serveur à Internet, même avec un mot de passe.
- Mode LAN sur un réseau partagé : risque documenté, à utiliser avec précaution.

## Signalement

Pour signaler une faille de sécurité, ouvrir une issue privée ou contacter le mainteneur. Ne pas publier de détail exploitable avant correction.

## Limites

- Limites de taille (`MAX_FILE_MB`), de durée (`MAX_DURATION_SEC`) et de délai d'analyse (`ANALYZE_TIMEOUT_SEC`).
- Vérification du type réel des fichiers.
- Sessions dans un répertoire dédié (`night-light-sessions`).

## Secrets

Aucune clé ni mot de passe dans le code. Tout se règle par variables d'environnement. Le cookie Deezer `DEEZER_ARL` n'est jamais versionné ni journalisé.