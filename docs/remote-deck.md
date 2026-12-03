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

Bloc Caddyfile :

```caddyfile
main.mprnl.fr {
    handle_path /cm-stats/* {
        reverse_proxy checkmate-stats:8099
    }
    # Télécommande Night Light : tunnel SSH vers un socket Unix.
    handle_path /nightlight/* {
        reverse_proxy unix//srv/nightlight/remote.sock
    }
    reverse_proxy homarr:7575
}
```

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
