# Distribution publique de Night Light

Note de décision pour l'issue #124. Tranche le périmètre public, légal et sûr avant toute diffusion large.

## Public cible

Soirée privée : usage personnel, amis, famille. Pas d'engagement sur des événements publics ni des installations permanentes en v1.

## 1. Deezer

Décision visée : la récupération Deezer est **activée par défaut et guidée dans
l'installeur**.

- L'assistant de premier lancement explique ce qu'est l'ARL, que c'est un cookie
  personnel, et que l'utilisateur est responsable de son usage.
- L'utilisateur colle son propre ARL ; aucun ARL ni clé n'est embarqué dans un
  installeur.
- La récupération peut cesser à tout moment côté Deezer : le mode fichier local
  reste complet et prioritaire, l'application fonctionne sans Deezer.

### État réel dans le code (2026-12)

Cette décision n'est **pas encore construite**. Il n'existe aujourd'hui ni champ
ARL dans l'assistant de premier lancement, ni réglage dans le dashboard, ni
mention de Deezer dans une page de l'interface : `DEEZER_ARL` ne vit que dans
l'environnement du processus serveur (`server/config.py`), et les secrets ne
sont volontairement jamais écrits sur disque.

Conséquences concrètes :

- un utilisateur qui lance l'application par un raccourci ne peut pas
  renseigner l'ARL, donc ne peut pas utiliser la récupération Deezer ;
- une recherche sans ARL affiche un message technique (« renseigne
  `DEEZER_ARL` dans l'environnement du serveur, puis relance-le ») qui ne
  convient pas à un utilisateur final ;
- le mode fichier local fonctionne sans Deezer, sans réseau et sans réglage.

Tant que ce n'est pas implémenté, la récupération Deezer reste une option
avancée, documentée pour un serveur lancé à la main. Le rendre accessible sans
terminal demande de stocker le secret dans le trousseau de l'OS (Secret Service,
Credential Manager, Keychain) ou de le faire saisir par le lanceur et de ne le
garder qu'en mémoire ; ce choix reste à trancher avant une diffusion large.

## 2. Secrets et services tiers

- Aucune clé Groq dans la distribution. Saisie par l'utilisateur, stockée dans le fichier de configuration protégé par les permissions de l'OS.
- Whisper téléchargé à la demande, pas dans l'installeur de base.
- Données sortant de la machine documentées : recherche Deezer, LRCLIB, Groq, Whisper. Aucun mode strictement hors ligne en v1 ; le mode fichier local fonctionne sans réseau pour l'analyse et le show.
- Mode hors ligne strict : non prévu en v1.

## 3. Licences et conformité

- Lister toutes les dépendances et leurs licences (SBOM généré en CI).
- ffmpeg : build LGPL, notice et offre de source.
- Modèles Whisper : licence et conditions de redistribution vérifiées.
- Polices, images, sons de démonstration : droits vérifiés.
- Fichier NOTICE ajouté, SBOM généré en CI.
- La licence MIT du projet reste compatible avec tout ce qui est embarqué.

## 4. Vie privée

- Aucune télémétrie par défaut.
- Télémétrie opt-in anonyme disponible : documentée, désactivable, jamais de chemins ni de titres de morceaux.
- Politique de confidentialité courte et lisible (voir `PRIVACY.md`).
- Aucun envoi de fichier audio en dehors de la machine sans action explicite.

## 5. Sécurité du serveur local

- Bind loopback par défaut confirmé, garde-fou `ALLOW_NETWORK` conservé.
- Pas de jeton de session : le bind loopback suffit pour v1.
- Protection contre les requêtes cross-origin d'une page web ouverte dans le navigateur.
- Limites de taille, de durée et de chemin vérifiées.
- Risque du mode LAN sur un réseau partagé documenté (voir `SECURITY.md`).
- Le serveur n'est jamais exposé à Internet, même avec un mot de passe.

## 6. Identité et promesse

- Nom public, description courte, captures, conditions d'usage définis.
- Public : soirée privée.
- Garanti : installation sans prérequis, premier show en trois actions, mode fichier local hors ligne pour l'analyse.
- Non garanti : qualité de l'analyse sur tous les morceaux, compatibilité avec tous les lecteurs, disponibilité de Deezer.
- Canal de signalement de sécurité prévu (voir `SECURITY.md`).

## Packaging (décisions complémentaires)

- Plateforme prioritaire : Windows d'abord, puis Linux, puis macOS.
- Forme de l'application : lanceur natif plus navigateur kiosque. Le navigateur reste le moteur de rendu.
- Signature de code : aucune en v1 (coût trop élevé). Bêta non signée avec avertissement antivirus documenté.
- SBOM et liste des licences générés en CI avec syft.

## Livrables associés

- `docs/distribution.md` (ce fichier).
- README mis à jour avec le périmètre public.
- `NOTICE`, `PRIVACY.md`, `SECURITY.md`.
- Liste des licences générée en CI.
- Checklist de release incluant ces points.

## Critères d'acceptation

- Aucune distribution ne contient de secret personnel.
- Le mode par défaut fonctionne sans Deezer, sans Groq et sans Whisper.
- Les obligations de licence sont satisfaites pour tous les composants embarqués.
- Les risques et limites sont écrits noir sur blanc.
