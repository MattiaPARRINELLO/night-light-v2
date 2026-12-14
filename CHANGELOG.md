# Changelog

Toutes les évolutions notables de ce projet sont consignées ici.
Le format suit [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/) et le
projet adhère à [SemVer](https://semver.org/lang/fr/).

## [2.2.0] - 2026-12-14

### Ajouté

- **Console manuelle `/controler-dmx`** : prise de main sur la salle aux couleurs
  d'un vrai pupitre, prioritaire sur le show. Le show revient après une prise
  manuelle, et l'univers complet est réémis à chaque image.
- **Suivi de teinte écran / salle** : la teinte du canvas est mesurée puis
  appliquée à la salle, avec accent d'un côté, fond d'ambiance et lissage du
  niveau et de la couleur vers leur cible, y compris avec un seul appareil.
- **Éditeur d'appareils** : ajout et retrait de canaux, gabarit PAR RGBW
  4 canaux, master dimmer facultatif.
- **Salle à un seul appareil** : dynamisation, battement sur le temps, flashes
  rendus à une lampe seule et extinction progressive à mesure qu'un riser monte.
- **Trames DMX complètes** : le serveur et la console envoient toujours les
  512 canaux, sans étendue de trame ; la salle s'éteint quand le patch devient
  vide.

### Corrigé

- **Sortie Open DMX** : ouverture de la liaison quand pyserial refuse
  250 000 bauds (#245).
- **Master dimmer facultatif** : niveau compté une seule fois et appareils
  dessinés correctement dans le simulateur.
- **Appareil seul déclaré en accent** : l'ambiance tient et les flashes gardent
  leur frappe.

## [2.1.3] - 2026-12-10

### Ajouté

- **Setup DMX persistant** : le patch, les presets et l'état de la salle sont
  désormais enregistrés côté serveur dans le dossier de données, et plus
  seulement dans le navigateur. Le lanceur ouvre un profil temporaire sur un
  port aléatoire : le setup était donc vidé à chaque lancement. Il survit
  maintenant aux lancements et aux mises à jour. Le preset actif reste
  volontairement transitoire, pour qu'un effet oublié ne rallume pas la salle.

## [2.1.2] - 2026-12-10

### Corrigé

- **Paroles dans l'application installée** : le binaire empaqueté ne chargeait
  pas les autorités de certification du système, donc tout appel HTTPS sortant
  échouait en `CERTIFICATE_VERIFY_FAILED` et les paroles LRCLIB n'arrivaient
  jamais. Le contexte HTTPS s'appuie désormais sur le bundle `certifi` embarqué,
  pour LRCLIB, Groq et l'API Deezer.

## [2.1.1] - 2026-12-10

### Corrigé

- **Couleurs stables par morceau** : la palette d'un morceau ne dépend plus des
  mesures d'analyse, qui bougeaient entre deux lectures (analyse rapide puis
  finale, tempo estimé différemment). Elle est tirée de l'identité annoncée du
  morceau (titre et artiste normalisés) et portée par le plan, donc un morceau
  retrouve toujours les mêmes couleurs, y compris après un réglage ou une
  bascule de profil en cours de lecture. Un fichier local déposé (`Song.mp3`)
  et le même morceau résolu par Deezer restent deux identités distinctes : ils
  peuvent recevoir des palettes différentes.
- **Statut DMX sans état intermédiaire** : une commande en cours (`configure`,
  `blackout`, étendue) ne laisse plus filtrer un statut partiel, y compris
  lorsqu'un statut périodique attendait son tour derrière le verrou d'envoi.
- **Diagnostic sans fausse panne** : la page affiche « Lecture du diagnostic en
  cours… » tant que le premier rapport n'est pas arrivé, au lieu d'annoncer un
  serveur injoignable avant même d'avoir essayé.

## [2.1.0] - 2026-12-09

### Ajouté

- **Clé Groq dans l'interface** : un bloc « Paroles assistées par IA » dans les
  réglages avancés du tableau de bord permet de saisir, remplacer ou effacer la
  clé utilisée pour choisir les mots marquants. Elle est stockée dans
  `secrets.json` en 0600, jamais réaffichée, et `GROQ_API_KEY` en environnement
  reste prioritaire. Le client est remplacé à chaud, sans redémarrage.
- **Guide des paroles** : nouvelle section du guide utilisateur (LRCLIB,
  métadonnées, nom de fichier `Artiste - Titre.mp3`, rôle de la clé Groq).

### Corrigé

- Le changement de clé oublie les paroles déjà calculées, et l'interface du
  champ ne peut plus lancer deux mutations à la fois ni laisser un message
  d'erreur disparaître.

## [2.0.3] - 2026-12-09

### Corrigé

- **Tableau de bord accessible** : en mode kiosque, aucune barre d'adresse ne
  permettait de rejoindre le tableau de bord après le lancement du show. Le
  lanceur ouvre désormais une seconde fenêtre sur `/dashboard`, avec son propre
  profil et son propre processus : la fermeture du show arrête tout, celle du
  tableau de bord laisse le show tourner. Sans Chrome, Chromium ni Edge, le
  tableau de bord s'ouvre dans le navigateur par défaut et n'est alors plus
  fermé avec l'application.

## [2.0.2] - 2026-12-09

### Corrigé

- **Récupération Deezer sur l'application installée** : le binaire empaqueté
  imposait son `libcrypto` à l'interpréteur Python externe de streamrip, qui
  échouait à importer son module `ssl` (`OPENSSL_3.3.0` introuvable). Les
  variables du gel sont retirées de l'environnement de la CLI.

### Ajouté

- **Cookie Deezer dans l'assistant** : une étape facultative, avec guide de
  lecture du cookie, remplace la découverte du bloc replié dans le tableau de
  bord.

## [2.0.1] - 2026-12-09

### Corrigé

- **Lanceur** : fermer la fenêtre kiosque arrête enfin le serveur, et Ctrl+C,
  SIGTERM ou SIGHUP ne laissent plus de serveur orphelin. Une fumée automatisée
  vérifie les deux chemins sous Linux.

## [2.0.0] - 2026-12-09

### Ajouté

- **Documentation utilisateur et support** : guide de démarrage, FAQ, guide
  projecteur et télécommande, désinstallation et réinitialisation du cache.
  Modèle de rapport de bug enrichi (version, OS, étapes, diagnostic copié) et
  procédure de support avec politique de version. Le README renvoie vers ces
  pages pour l'usage.
- **Qualité multi-OS** : tests unitaires, lint, types et build sur Linux,
  Windows et macOS ; parcours navigateur critiques sur les trois OS à chaque
  push `main` ; fumée du binaire empaqueté (lancement, health, page, arrêt) ;
  vérification d'absence de secrets dans les artefacts ; marqueurs de
  plateforme appliqués explicitement ; tests de non-régression sur les sept
  formats audio documentés.
- **Refrain et lumière de la salle projetée** : en mode concert, un refrain
  détecté dans les paroles allume toute la surface projetée, qui sert de source
  de lumière pour la soirée. Une nappe additive pleine image s'ajoute aux
  faisceaux, avec une respiration légère sur le temps fort. Les lignes de
  refrain sont fusionnées en blocs (les respirations courtes ne coupent pas la
  lumière), avec une montée et une extinction douces. Le profil standard et le
  direct sans paroles calées restent inchangés.
- **Blinders de concert enrichis** : le profil dynamique gagne une seconde barre
  de huit blinders en façade, sous les barres LED, avec sa propre traverse et un
  motif complémentaire de la barre du pont (quand le pont allume tout, la façade
  alterne). Les blinders du concert sont des **LED** : chaque cellule éclaire
  réellement dans une des deux couleurs du morceau, avec cône large, cœur de
  faisceau, tache au sol et halo saturé, plus un flare anamorphique. Les gros
  blinders passent de quatre à six pods, décalés en profondeur, avec halo
  couleur, croix lumineuse et nappe d'impact colorée. Le mode rave et le rendu
  standard restent inchangés (filament tungstène en standard).
- **Direction musicale du mode direct** : le direct ne se contente plus de
  niveaux lissés. `liveDirector.ts` détecte les temps forts (seuil adaptatif,
  intervalle estimé, BPM), les impacts (saut de rms relatif au niveau habituel)
  et les montées (pente d'énergie), avec un gain automatique pour que le show
  utilise toute la dynamique quel que soit le volume de la source. Le rendu
  reçoit ainsi des flashs admis, un wash, un strobe sur les vrais impacts, une
  onde de choc, des confettis/CO2 et des familles qui battent sur la musique.
  `livePlan.ts` remplace la scène unique magenta-cyan par un plan de douze
  heures : 46 familles et 8 palettes tournantes, une scène toutes les 24 à 42 s,
  profil concert dynamique par défaut. Deux nouveaux tests unitaires couvrent la
  détection et les propriétés du plan.

- **Refrains sans reprise de production (R7)** : un matériau répété au moins
  trois fois et qui tranche avec ses voisins reste un refrain même quand la
  production n'a pas de creux avant (Lune de fiel : 53,3 / 123,5 / 208,2 s au
  lieu de zéro). La règle R4/R5 reste inchangée et prioritaire, aucun faux
  refrain ajouté sur le corpus annoté. `ANALYZER_VERSION` passe à 6. Détail :
  `docs/r7-refrains-repetition.md`.
- **Reprises de production sans condition de basse (R5)** : un retour d'énergie
  après un creux net peut corroborer un refrain même quand la basse continue
  (Latch, One More Time). Les drops restent un sous-ensemble strict des
  reprises et leurs horodatages sont inchangés ; une reprise sans drop
  n'allume ni flash ni plateau concert. Détail : `docs/r5-reprises.md`.
- **File multi-source** : modèle `QueueTrack`, résolution Deezer par ID puis
  ISRC (contrôle de durée ±3 s) puis recherche ; file Deezer via userscript
  (`userscripts/deezer-queue.user.js`). Repli MPRIS seul si rien n'est configuré.
- **Préchargement des 2 suivants** : résolution + analyse complète, cache
  uniquement, avec un second worker d'analyse dédié pour ne jamais faire
  attendre le morceau courant. Coût mémoire mesuré : ~259 Mo par worker.
- **SSE des jobs** : `/api/jobs/{id}/stream` remplace le polling, qui reste en
  repli après 5 s sans événement. `loadavg` et le nombre de jobs actifs sont
  ajoutés à `timings`.
- **Processus d'analyse persistant** : un worker préchauffé au démarrage (imports
  + JIT numba) réutilisé entre les morceaux ; une annulation le tue et en relance
  un préchauffé en arrière-plan. L'analyse complète passe d'environ 5 s à froid
  par processus à ~1,8 s à chaud.
- **Phases d'analyse** : durées détaillées (démarrage worker, décodage,
  rééchantillonnage, onset, beat_track, onsets, stft, bandes/rms, courbes,
  montées, sérialisation) publiées dans `timings.analysisPhases` et affichées
  dans le dashboard.
- **Analyse en 2 passes** : une passe rapide sur une fenêtre de 45 s autour de
  la position MPRIS publie une analyse partielle (`coverage`) en moins d'une
  seconde après le téléchargement, puis l'analyse complète remplace le plan en
  fin de scène, avec la même graine. Seule l'analyse finale entre dans le cache.
  Le front rend en mode live hors de la zone couverte et extrapole la grille de
  beats ; un tempo partiel au double/halve est réaligné sur le tempo final à la
  scène suivante.
- **Fondu enchaîné** à l'entrée d'un show synchronisé : le live et le rendu
  analysé sont dessinés hors écran puis composités en ease-in-out, sans frame
  noir. La bascule vise le prochain temps fort (au plus un temps) ou l'impact
  d'une montée dans les 4 s ; elle se raccourcit à 0,6 s si la qualité passe
  sous 0,5. L'ancien fondu noir reste disponible dans le dashboard.
- **Détection MPRIS temps réel** : `playerctl --follow metadata` remplace le
  polling 1 s, avec redémarrage automatique et polling de secours. Les
  changements partent en SSE (`/api/now-playing/stream`), le front ne sonde le
  lecteur que si le flux est coupé.
- **Calage plus rapide** : `tryAutoSynced` essaie immédiatement puis avec des
  intervalles croissants (250 ms, 500 ms, 1 s…), au lieu d'attendre 2 s entre
  chaque tentative.
- **Analyse annulable** : le process d'analyse est tué quand MPRIS passe à un
  autre morceau, sauf au-delà de 80 % de progression pour alimenter le cache.
- **Chronologie du morceau** : le serveur mesure recherche, téléchargement,
  analyse et cache ; l'écran de show ajoute le calage et le premier frame. Le
  dashboard affiche la chaîne détecté → trouvé → téléchargé → analysé → calé →
  premier frame pour le morceau en cours.
- **Cache d'analyse** : une réécoute du même morceau (même clé Deezer et même
  `ANALYZER_VERSION`) ne relance plus librosa. Écriture atomique, invalidation
  des JSON corrompus et purge LRU via `ANALYSIS_CACHE_MAX_MB`.
- Tableau de bord complet : analyse du morceau en cours (courbes d'énergie et de
  bandes, sections, temps forts, montées, curseur du show), VU-mètres, progression,
  pulsation au tempo, section active, prochains événements, états capture et rendu.
  Le dashboard réclame l'**analyse complète** à l'écran de show (une seule fois,
  via le canal de contrôle) car l'état publié en continu n'en porte qu'un résumé.
- Détection de la **structure répétitive** du morceau : chaque section reçoit un
  groupe et un rôle (intro, couplet, refrain, pont, outro). Les passages d'un même
  groupe se répètent à l'identique dans le show (même famille visuelle et même
  teinte), et le refrain force l'énergie et la complémentaire. Le HUD affiche ce
  rôle.
- **Métrique dominante** (`meter`) : une estimation par autocorrélation de
  l'accentuation distingue le ternaire (3/4) du binaire (4/4), avec repli à 4 en
  cas de confiance faible. La grille du show suit cette métrique au lieu de
  supposer 4/4.
- **Subdivision du médium** : courbes `midLow` (150–600 Hz) et `midHigh`
  (600–2500 Hz) en plus de `mid`, pour séparer le corps du bas-médium de la
  présence des caisses claires.
- **Morceaux continus** : quand aucun matériau ne revient (jazz, ambient, métal
  progressif), le découpage passe par une courbe de nouveauté sur
  l'auto-similarité MFCC et les sections reçoivent des rôles de progression
  (exposition, développement, climax, résolution).

### Corrigé

- **Morceau non reconnu relancé automatiquement** : un refus `no_match` était
  traité comme définitif, alors que le lecteur publie parfois son titre avant
  des métadonnées complètes. La résolution automatique est désormais retentée
  après 1,5 s puis 2 s tant que le même morceau joue ; les autres refus
  (ambiguïté, Deezer non configuré, résultat périmé) restent définitifs.
- **Résolution d'un morceau annoncé avec une durée périmée** : un lecteur peut
  publier le nouveau titre avant sa durée. La résolution partait alors avec
  l'ancienne durée, tous les candidats étaient écartés (`durée incompatible`) et
  le morceau restait en échec jusqu'au suivant : il fallait changer de morceau
  puis revenir. Une correction de la durée du même morceau réarme désormais la
  résolution.
- **Piste Deezer exacte** : quand le lecteur expose l'URL Deezer de la piste
  (`xesam:url`), son identifiant est transmis à la résolution au lieu d'une
  recherche par titre seul, qui pouvait retomber sur une autre version
  (live/studio). Un identifiant local ou refusé par Deezer laisse la recherche
  reprendre la main.
- **Erreur de durée plus claire** : le message nomme la version téléchargée et
  précise qu'il s'agit d'une autre version du morceau.

### Retiré

- **Découpage du morceau en sections (couplet/refrain)** : la détection coûtait
  cher dans le budget d'analyse et multipliait les fausses frontières (refrains
  enchaînés). Le morceau est désormais décrit par une **section unique**, de 0 à
  la fin, étiquetée d'après son énergie ; le spectacle suit l'énergie, les
  montées et les temps forts. `server/structure.py` et la phase « Structure
  musicale » disparaissent.

### Ajouté

- **Éventail du plafond** : l'éventail de faisceaux peut désormais partir du haut
  de l'écran, en miroir de celui du bas. Les deux s'allument ensemble ou l'un
  sans l'autre, au fil du morceau.
- **Harnais de tests et CI** : corpus de référence déterministe (10 pistes, hash
  stable), tests de propriétés du plan et du rendu, contrats croisés, mesures
  A/B versionnées (`docs/metrics/`) et job CI « parcours navigateur » Playwright.
- **Signatures de drop** : chaque drop tire sa signature (lyres, barres LED,
  blinders, teinte) de la graine, au lieu de rejouer un geste unique.

### Modifié

- **Sélection de scène déterministe** : la graine compte réellement dans le
  tirage des familles (le `Math.floor` du tirage annulait la fraction), et les
  drops, les variations et la teinte sortent de la même graine.
- **Brillance recalibrée** : la brillance est une moyenne de la courbe aiguë et
  son seuil passe de 0,62 à 0,30, ce qui rend de nouveau la branche « aérien »
  atteignable.
- **Teinte bornée au morceau** : la dérive de teinte est limitée à un budget
  (90° sur 10 min) au lieu de dériver sans limite (240° mesurés).
- **Cadence musicale des flashs** : les flashs suivent les temps forts pendant
  un drop et une phrase hors drop, au lieu d'un écart minimal fixe.
- **`ANALYZE_TIMEOUT_SEC` est désormais appliqué** : l'analyse tourne dans un
  process dédié et une limite dure tue le worker, avec une erreur `timeout`
  explicite au lieu d'un blocage silencieux.
- Résolution des morceaux suivie comme une **pile** et non une file : le morceau
  courant est téléchargé et analysé en premier ; les morceaux sautés sont
  téléchargés ensuite pour rester en cache, mais sans être affichés.
- Le schéma d'analyse passe en **version 2** (sections enrichies) ; la détection
  de structure ajoute une phase d'analyse.
- La structure couplet/refrain est calculée **en local avec librosa**, sur le
  spectre et les temps forts déjà obtenus (chroma + MFCC par temps fort). La
  dépendance `msaf` est retirée, avec ses sous-dépendances (matplotlib, pandas…) :
  l'analyse complète retombe de ~30 s à ~4 s sur un morceau de 2 min.

### Corrigé

- **Récupération automatique d'un morceau jamais relancée** : un échec
  passager (serveur redémarré, 5xx, réseau) était traité comme définitif, le
  morceau restait en direct sans spectacle et le suivi du lecteur ne réessayait
  plus pour cette piste. Une relance est désormais programmée (2 s, 5 s, 15 s)
  tant que le même morceau joue ; les refus définitifs (morceau absent, Deezer
  non configuré, résultat périmé) ne sont pas relancés. Une recherche annulée
  par un changement de morceau n'est plus journalisée comme un échec, et le
  message d'alerte inclut la raison réelle.
- **Plafond de jobs saturé par les jobs terminés** : `MAX_ACTIVE_JOBS`
  comptait aussi les analyses terminées ou en erreur qui attendaient d'être
  lues, si bien qu'après une longue écoute toute nouvelle récupération était
  refusée en 503. Seuls les jobs encore en cours comptent désormais.
- **Segfault numba/librosa au démarrage** : l'API et le worker d'analyse
  compilaient en même temps dans le même cache disque numba ; deux
  compilations concurrentes pouvaient corrompre l'index et tuer l'interpréteur
  au chargement suivant (`Segmentation fault` dans `librosa/beat.py`). La
  compilation est désormais sérialisée par un verrou inter-process, le worker
  démarre avant le préchauffage de l'API, et un cache corrompu est purgé
  automatiquement (une fois) quand le worker meurt au préchauffage.
- **Flux SSE du lecteur** : le serveur n'émettait que sur changement de morceau,
  donc le client prenait 5 s de silence pour une coupure et basculait en polling
  (`SSE morceau indisponible · polling de secours`) à chaque plage stable. Le
  flux envoie désormais un battement `event: ping` toutes les 2 s ; le repli
  n'est déclenché que sur une vraie perte (flux fermé ou silence anormal).
- **CI navigateur** : cinq scripts e2e (`browser_check`, `fallback_check`,
  `family_check`, `scene_fade_check`, `shots`) calculaient la racine du dépôt un
  niveau trop bas, donc ne trouvaient pas `.venv/bin/uvicorn` ; la racine est
  désormais partagée et le journal de l'API est remonté quand elle ne démarre
  pas.
- **Drop après un cut** : la fin d'une montée peut désormais enjamber un silence
  franc de 150 à 450 ms et se caler sur le premier onset énergique qui suit le
  creux, au lieu de rester sur le dernier bruit du riser.
- **Détection du morceau joué** : un lecteur qui n'expose pas l'artiste
  (fichiers locaux, lecteurs partiels) était ignoré, l'indicateur « Lecteur
  détecté » restait caché et la résolution automatique ne partait jamais.
- La conversion des champs du suivi du lecteur (`position_sec`, `duration_sec`,
  `updated_at`) est corrigée : le show reprend à la position du lecteur et la
  durée est transmise à la résolution.
- Une résolution automatique qui échoue (morceau absent du catalogue, Deezer non
  configuré) ne remplace plus le show en cours par l'écran d'erreur.
- **Éventail de faisceaux** : la source était posée 2 % sous le bord bas de
  l'écran, donc on ne la voyait jamais s'allumer, et ses rayons les plus ouverts
  partaient vers le bas, hors cadre — parfois il n'en restait qu'un. La source
  est ramenée dans le cadre et l'ouverture est bornée pour que tous les rayons
  entrent.

### Modifié

- **Blinders dans le budget couleur** : la barre du pont et les gros pods ne
  jouent plus le filament tungstène (blanc chaud, ambre, rouge), qui sortait de
  la palette du morceau. Toutes les cellules puisent dans les une à trois
  couleurs de la scène, la principale occupant la majorité de la barre ; à
  pleine puissance la diode se délave légèrement sans changer de teinte. Leur
  champ de lumière gagne trois cônes emboîtés à bords doux (fumée, enveloppe,
  cœur), une légère ouverture vers l'extérieur et une tache au sol elliptique.
  Une **rangée de six blinders de face** s'ajoute à l'avant-scène, tournée vers
  le public : halo frontal, voile vertical et flare en croix, sans cône vers le
  sol, dessinée après le lavage d'impact pour rester visible. Elle claque sur le
  kick en mode concert (impulsion de temps fort pondérée par la basse), avec une
  veilleuse entre les frappes.


### Ajouté

- Analyse audio serveur (librosa) : tempo, temps forts, attaques, bandes de
  fréquences, énergie, sections et montées.
- Vingt-cinq familles visuelles tournantes, sur trois échelles de renouvellement
  (phrase, variation, dérive).
- Surface de fumée pour des faisceaux diffus, sans effondrement du framerate.
- Palette par morceau, bascule sur la complémentaire aux moments forts.
- Tableau de bord séparé (`/dashboard`), relié à l'écran de show par
  `BroadcastChannel`.
- Synchronisation sur un lecteur externe via MPRIS (`playerctl`), avec repli par
  corrélation d'énergie.
- Capture audio système (PipeWire/PulseAudio) et rendu en direct.
- Récupération d'un morceau par titre/artiste via Deezer (streamrip, opt-in par
  `DEEZER_ARL`).
- Overlay de debug (touche `D`) et journal console catégorisé.

### Modifié

- Le show est une fonction du temps musical (`audio.currentTime`) : aucune
  dérive, y compris après pause, reprise ou saut.

[Non publié]: https://github.com/MattiaPARRINELLO/night-light-v2/compare/v2.2.0...HEAD
[2.2.0]: https://github.com/MattiaPARRINELLO/night-light-v2/releases/tag/v2.2.0
[2.1.3]: https://github.com/MattiaPARRINELLO/night-light-v2/releases/tag/v2.1.3
[2.1.2]: https://github.com/MattiaPARRINELLO/night-light-v2/releases/tag/v2.1.2
[2.1.1]: https://github.com/MattiaPARRINELLO/night-light-v2/releases/tag/v2.1.1
[2.1.0]: https://github.com/MattiaPARRINELLO/night-light-v2/releases/tag/v2.1.0
[2.0.3]: https://github.com/MattiaPARRINELLO/night-light-v2/releases/tag/v2.0.3
[2.0.2]: https://github.com/MattiaPARRINELLO/night-light-v2/releases/tag/v2.0.2
[2.0.1]: https://github.com/MattiaPARRINELLO/night-light-v2/releases/tag/v2.0.1
[2.0.0]: https://github.com/MattiaPARRINELLO/night-light-v2/releases/tag/v2.0.0
