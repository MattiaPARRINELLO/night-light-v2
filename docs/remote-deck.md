# Télécommande distante et deck Android

La salle peut être pilotée depuis un téléphone hors du réseau local, sans
exposer l'application Night Light entière. Le chemin public ne sert qu'un
WebSocket de contrôle protégé par jeton.

## Architecture

```
APK Android
  └── wss://main.mprnl.fr/nightlight/api/remote
        └── Caddy sur le VPS Oracle (TLS)
              └── socket Unix /srv/nightlight/remote.sock
                    └── tunnel SSH inverse
                          └── 127.0.0.1:8787 sur le PC
                                └── FastAPI /api/remote
```

- Le serveur local reste sur `127.0.0.1` : `enforce_network_guard` et
  `ALLOW_NETWORK` ne changent pas.
- Caddy ne relaie que `/nightlight/*` vers le socket Unix. Le reste du domaine
  répond `404`, donc ni le dashboard, ni le studio, ni l'API complète ne sont
  exposés.
- Le tunnel SSH est sortant depuis le PC. Aucun port entrant n'est ouvert sur
  le PC, et le socket Unix n'est pas joignable depuis Internet.
- Le WebSocket porte `Authorization: Bearer <jeton>`, comparé en temps constant
  par le serveur. Le jeton n'apparaît ni dans l'URL, ni dans les logs.

## Adresse LAN et QR

Le QR code et le ticket opérateur (`/api/remote/ticket`, `/api/remote/qr.svg`)
ne sont proposés que si une adresse IPv4 privée joignable depuis un téléphone
de la salle est trouvée.

- La détection automatique privilégie l'adresse source de la route par défaut
  (aucun paquet envoyé), puis se rabat sur les adresses privées du nom de la
  machine.
- Si plusieurs interfaces existent (VPN, pont Docker, second réseau), la
  détection peut choisir une adresse que le téléphone n'atteint pas. Forcer
  l'adresse de la carte de la salle avec `NIGHTLIGHT_LAN_ADDRESS`, par exemple
  `NIGHTLIGHT_LAN_ADDRESS=192.168.1.42` dans `.env`.
- Une valeur vide, non privée, loopback ou link-local est ignorée et le QR est
  masqué. Sans trame publique (`NIGHTLIGHT_PUBLIC_URL`), le lien invité pointe
  vers `http://<adresse>:<port>/remote#g=<jeton>`.

## Jeton

Le jeton vit dans l'environnement, jamais dans le dépôt :

```bash
# dans .env, ignoré par Git
NIGHTLIGHT_REMOTE_TOKEN=<64 caractères hexadécimaux>
```

Une copie locale pour l'APK est disponible dans
`~/.config/night-light/remote-token` (mode 600). Le serveur le lit au
démarrage : changer le jeton impose un redémarrage de l'API, puis la mise à
jour du jeton dans les réglages de l'APK.

Sans `NIGHTLIGHT_REMOTE_TOKEN`, `/api/remote` et `/api/remote/health` ne sont
pas enregistrés : ils répondent `404`.

## VPS Oracle

Le VPS héberge Caddy dans `/opt/homarr`. La configuration ajoute un relais sous
`main.mprnl.fr`, car `light.mprnl.fr` n'a pas d'enregistrement DNS actif.

## Invités (accès public à la file)

Les invités ne doivent pouvoir que consulter la file, chercher et ajouter des
morceaux. La lumière, les commandes show et les actions destructrices
(vider, retirer, réordonner, lire, pause, suivant) restent réservées à
l'opérateur.

- **Jeton invité** : généré au démarrage comme le jeton opérateur, ou fixé par
  `NIGHTLIGHT_GUEST_TOKEN` pour garder le même lien pendant une soirée.
- **Base publique** : `NIGHTLIGHT_PUBLIC_URL=https://main.mprnl.fr/nightlight`
  fait pointer le QR invité vers le tunnel. Sans elle, le QR pointe vers
  l'adresse LAN.
- **Ticket et QR invités** : `/api/remote/guest-ticket` et
  `/api/remote/guest-qr.svg`, servis uniquement à la boucle locale. C'est ce
  lien que le dashboard et l'écran de show affichent désormais. Le jeton
  voyage dans le fragment `#g=…`.
- **Rôle** : `GET /api/player/session` renvoie `operator` ou `guest`. La page
  `/remote` masque l'onglet Lumière et les commandes de lecture pour un
  invité.
- **Premier morceau d'un invité** : quand rien ne joue (`current` nul), un
  invité peut ajouter un morceau avec `autostart` et le serveur démarre le
  premier de la file. Dès qu'un morceau joue, `autostart`, `play` et `replace`
  restent réservés à l'opérateur (403 `Réservé à l'opérateur.`). Les quotas
  invités (5 morceaux en attente, 30 dans la file, 10 minutes par morceau,
  cadence de 15 s) s'appliquent avant l'ajout, autostart compris.
- **Annulation** : `DELETE /api/player/queue/entries/{id}/mine` avec le jeton
  invité et l'en-tête `X-Nightlight-Owner` retire son propre ajout pendant
  60 s, qu'il soit encore en attente ou déjà lancé comme courant. Un invité ne
  peut jamais retirer le morceau d'un autre (403).

Le tunnel public ne doit exposer que la page et les routes utiles aux invités.
Le proxy ajoute `X-Nightlight-Public: 1` (et remplace toute valeur envoyée par
le client) : le serveur traite alors la requête comme publique même si elle
arrive de la boucle locale par le tunnel, et le jeton devient obligatoire.

Sans jeton, sur le tunnel public, seules les pochettes en lecture
(`GET /api/player/cover?url=...` et `GET /api/library/cover?path=...`) restent
accessibles : les balises `<img>` ne peuvent pas envoyer d'en-tête
`Authorization`. Le proxy `cover` n'accepte que les URLs HTTPS du CDN Deezer
(redirections comprises) et la pochette bibliothèque reste confinée au dossier
de musique, donc aucune requête arbitraire (SSRF) n'est possible. Toute autre
route API sans jeton répond 403.

Le serveur applique aussi une liste blanche : en rôle `guest`, seules les
routes de la file (`/api/player/*`), la recherche bibliothèque
(`GET /api/library` sans `path`) et les pochettes (`/api/library/cover`,
`/api/player/cover`) sont ouvertes. Les réglages, le DMX, le cache, l'analyse,
les jobs, les mutations de bibliothèque et `status`/`progress` exigent le jeton
opérateur. Sans dossier de musique configuré, `GET /api/library` renvoie 200
avec une liste vide et le message `Aucun dossier de musique configuré.` au lieu
d'une erreur 400. Côté Caddy, on n'expose donc pas tout `/api/library/*` :

```caddyfile
main.mprnl.fr {
    handle_path /cm-stats/* {
        reverse_proxy checkmate-stats:8099
    }
    # Télécommande Night Light : tunnel SSH vers un socket Unix.
    # Seules la page invité, ses assets et l'API de file sont exposés.
    @nightlight path /nightlight/remote /nightlight/assets/* /nightlight/manifest.webmanifest /nightlight/sw.js /nightlight/icon.svg /nightlight/api/player/* /nightlight/api/control /nightlight/api/library /nightlight/api/library/cover /nightlight/api/remote/*
    handle @nightlight {
        uri strip_prefix /nightlight
        reverse_proxy unix//srv/nightlight/remote.sock {
            header_up X-Nightlight-Public 1
        }
    }
    reverse_proxy homarr:7575
}
```

Les WebSockets (`/api/control`, `/api/remote`, `/api/player/ws`, `/ws/dmx`)
refusent une origine distante non configurée. `/ws/dmx` exige en plus le jeton
opérateur (en-tête `Authorization: Bearer` ou `?token=`), sauf le navigateur
local de la machine du show.

Le bloc `handle @nightlight` s'appuie sur `base: "./"` côté Vite : la page
`/nightlight/remote` charge ses scripts en relatif et tous les appels REST ou
WebSocket portent le préfixe `/nightlight`.

Sous ce préfixe, seules `/nightlight/remote`, ses assets et les routes
whitelistées ci-dessus existent. Caddy retire `/nightlight` avant de pousser au
socket, donc le serveur FastAPI voit `/remote`, `/dashboard`, `/api/...` comme à
la racine ; `/nightlight/dashboard` n'est pas dans le matcher et n'est jamais
transmis. En accès direct au serveur, les pages du show et du tableau de bord
(`/`, `/dashboard`, `/effets`, `/dmx`, `/diagnostic`) répondent 403 avec une
page « Accès refusé » dès qu'elles viennent du réseau local ou du tunnel ;
seule `/remote` et ses assets restent servis aux téléphones.

Le conteneur Caddy monte le dossier du socket :

```yaml
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile
      - caddy_data:/data
      - caddy_config:/config
      - ./nightlight:/srv/nightlight
```

Appliquer sans recréer tout le site :

```bash
sudo docker exec caddy caddy reload --config /etc/caddy/Caddyfile
```

Si le volume vient d'être ajouté, recréer une fois le conteneur Caddy :

```bash
sudo docker compose -f /opt/homarr/docker-compose.yml up -d caddy
```

Sauvegarder `Caddyfile` et `docker-compose.yml` avant toute modification.

## Tunnel local

Service utilisateur systemd :

```
~/.config/systemd/user/nightlight-tunnel.service
```

Il retire le socket distant, ouvre le tunnel SSH et redémarre seul :

```bash
systemctl --user status nightlight-tunnel.service
systemctl --user restart nightlight-tunnel.service
```

Le tunnel pointe vers `127.0.0.1:8787`, le port de l'API Night Light. Si l'API
est arrêtée, le socket existe quand même et Caddy répond `502` ; ce n'est pas
une panne du tunnel.

## APK Android

- Branche : `feat/android-deck`
- Source : `android/`
- APK construit : `android/build/nightlight-deck.apk` sur la branche
  `feat/android-deck`, et copie locale `~/Bureau/nightlight-deck.apk`
- Package : `fr.mprnl.nightlight.deck`
- URL par défaut : `wss://main.mprnl.fr/nightlight/api/remote`
- Jeton : à coller dans les réglages de l'application, jamais dans le dépôt.

Le deck propose le boost de strobe à maintenir, les pads de presets DMX, le
blackout, le mode réduit, le mode sans flashs, l'intensité et les flashs. Les
looks restent automatiques et l'état est publié en lecture seule.

Reconstruire :

```bash
android/build.sh
```

L'APK est signé en debug, pour une installation personnelle. Il ne remplace
pas une signature de release.

## Vérifier

```bash
curl -H "Authorization: Bearer $(cat ~/.config/night-light/remote-token)" \
  https://main.mprnl.fr/nightlight/api/remote/health
# {"ok":true}

curl https://main.mprnl.fr/nightlight/api/remote/health
# 403
```

Le chemin public ne fonctionne que si le serveur qui écoute sur `8787` contient
le code de `/api/remote`. Un ancien checkout renvoie `404` ; redémarrer le
serveur depuis la branche à jour. Si aucun serveur n'écoute, Caddy renvoie
`502`.
