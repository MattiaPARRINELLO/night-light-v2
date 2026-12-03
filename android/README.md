# Night Light Deck (Android)

Deck de lumière natif pour piloter la salle Night Light depuis un téléphone.
Kotlin, Views et Canvas, une seule activité, aucune dépendance d'interface.

## Construire

Prérequis : Java 21, SDK Android avec la plateforme 37, Gradle 9.x.
`local.properties` (non versionné) doit contenir `sdk.dir=/chemin/vers/Android/Sdk`.

```bash
cd android
./build.sh
```

L'APK est copié dans `android/build/nightlight-deck.apk` (debug, signé avec la clé
de debug locale). Installation :

```bash
adb install -r android/build/nightlight-deck.apk
```

## Utiliser

Au premier lancement, l'écran de réglages s'ouvre : coller l'adresse du serveur
(par défaut `wss://main.mprnl.fr/nightlight/api/remote`) et le jeton d'accès, puis
`ENREGISTRER ET CONNECTER`. Le bouton sauvegarde les deux valeurs dans les
préférences privées de l'application et reconnecte immédiatement.

- **BOOST** : maintenir le grand pad central. Il envoie `strobe-boost` avec une
  durée de 8 s, renouvelée tant que le doigt reste posé. Relâcher coupe le boost.
- **Presets DMX** : un appui envoie `dmx-preset`. Les presets `hold` restent
  actifs, les autres s'éteignent seuls. La grille défile si la liste est longue.
- **BLACKOUT / RÉDUIT / SANS FLASH** : envoie le réglage correspondant.
- **INTENSITÉ / FLASHS** : curseurs de 0 à 1,5, envoi pendant le glissement.
- **Bandeau** : état de la connexion, morceau en cours, mode et état des looks
  automatiques (lecture seule, `AUTO ?` si le serveur ne le fournit pas).
- **Démo** : sans jeton, ou avec le mode démo activé, le deck affiche un état
  factice complet et ne touche pas au réseau. Utile pour tester l'interface.

Le deck reste en immersion, accepte le portrait et le paysage, et se reconnecte
seul avec un backoff de 0,5 s à 15 s.

## Protocole

WebSocket `wss://main.mprnl.fr/nightlight/api/remote` (Caddy proxifie
`/nightlight/*`), avec `Authorization: Bearer <jeton>`.

- Émission : `{"version":1,"at":<ms>,"command":{...}}`
- Réception : `{"version":1,"at":<ms>,"state":{...}}`

Commandes utilisées : `hello`, `set-settings` (patch `intensity`, `flashes`,
`blackout`, `reduced`, `noflash`), `strobe-boost` (`active`, `durationSec`) et
`dmx-preset` (`id`). L'état est lu de façon tolérante : `settings`, `dmxPresets`
(`id`, `name`, `hold`), `analysis`, `sync`, `track`, `mode` et `autoLooks` sont
tous optionnels.

## Sécurité

Le jeton est saisi masqué, stocké dans `SharedPreferences` privées, jamais
journalisé, et la sauvegarde Android est désactivée. Le trafic en clair est
refusé sauf vers `localhost` et l'émulateur (`10.0.2.2`). Ni l'APK, ni
`local.properties`, ni une quelconque signature ne sont versionnés.
