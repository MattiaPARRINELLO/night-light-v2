# Accessibilité et sécurité lumineuse

Ce document décrit ce que la vérification `bun run check:a11y` contrôle
réellement, les seuils retenus, et ce qui reste hors de portée d'un test
automatique. Il correspond au bloc « Accessibilité et sécurité lumineuse » de
l'issue #125.

## Lancer le contrôle

```bash
bun run build          # l'API sert dist/
bun run check:a11y
```

Le script démarre une API temporaire, ouvre le dashboard, l'assistant et
l'écran de show dans Chromium via Playwright, puis vérifie les points
ci-dessous. Il échoue au premier point non tenu et affiche pour chaque texte
son ratio mesuré.

## Contraste du dashboard

### Méthode

Le test parcourt une liste de textes représentatifs du dashboard (titre,
constat de synchronisation, notes, libellés et valeurs de statut, étiquettes,
liens, libellés de champs, légende). Pour chacun, il lit la couleur et la
taille réelles dans le navigateur (`getComputedStyle`), remonte les fonds
jusqu'au premier opaque, compose les couches semi-transparentes, puis calcule
le ratio de contraste WCAG 2.1 :

```
(L1 + 0.05) / (L2 + 0.05)
```

avec la luminance relative calculée sur les canaux sRGB linéarisés. Aucune
valeur de couleur n'est codée en dur dans le test : un changement de palette
est immédiatement mesuré.

En complément, `axe-core` exécute ses règles WCAG 2.0/2.1 niveaux A et AA sur
le dashboard, l'assistant et l'écran de show, ce qui couvre les rôles ARIA, les
libellés de formulaires et le contraste qu'il sait résoudre.

### Seuils

| Type de texte | Seuil appliqué |
| --- | --- |
| Texte normal | AA, ratio ≥ 4,5:1 |
| Grand texte (≥ 24 px, ou ≥ 18,66 px en gras ≥ 700) | AA large, ratio ≥ 3:1 |

### Résultats mesurés

Valeurs relevées sur la palette actuelle (`--text #f2f2f2`, `--muted #b4b4b4`,
`--faint #949494`, fonds `#000000`, `#0e0e0e`, accent de statut `#e5566f`) :

| Texte | Taille / graisse | Couleur sur fond | Ratio | Seuil |
| --- | --- | --- | --- | --- |
| Titre de la page | 24 px / 600 | `#f2f2f2` sur `#000000` | 18,76:1 | 3 |
| Constat de synchronisation | 14 px / 400 | `#b4b4b4` sur `#000000` | 10,13:1 | 4,5 |
| Note sous un panneau | 13 px / 400 | `#949494` sur `#0e0e0e` | 6,36:1 | 4,5 |
| Libellé de statut | 12 px / 400 | `#949494` sur `#0e0e0e` | 6,36:1 | 4,5 |
| Valeur de statut (alerte) | 18 px / 500 | `#e5566f` sur `#0e0e0e` | 5,42:1 | 4,5 |
| Étiquette de panneau | 12 px / 400 | `#949494` sur `#0e0e0e` | 6,36:1 | 4,5 |
| Sous-titre de marque | 12 px / 400 | `#949494` sur `#000000` | 6,92:1 | 4,5 |
| Lien d'accès rapide | 13 px / 400 | `#b4b4b4` sur `#000000` | 10,13:1 | 4,5 |
| Artiste du morceau | 13 px / 400 | `#b4b4b4` sur `#0e0e0e` | 9,31:1 | 4,5 |

Tous les textes mesurés passent AA. Le point le plus juste est la valeur de
statut en rouge `#e5566f` (5,42:1), encore au-dessus du seuil de 4,5:1.

## Rôles, libellés et ordre de focus

Le test vérifie que :

- chaque élément focalisable visible du dashboard possède un nom accessible
  (`aria-label`, `aria-labelledby`, `<label>`, contenu texte ou `title`) ;
- aucun `tabindex` positif ne casse l'ordre du document ;
- les six premières tabulations suivent l'ordre du DOM ;
- le focus clavier est visible (`:focus-visible`, contour de 2 px) ;
- `axe-core` ne relève aucune violation WCAG A/AA sur le dashboard,
  l'assistant et l'écran de show.

Défauts corrigés dans cette passe :

- la zone de dépôt du dashboard et de l'écran de show portait `role="button"`
  autour d'un vrai bouton : contrôles interactifs imbriqués. Le rôle et le
  `tabindex` ont été retirés, le bouton « Choisir un fichier » reste la cible
  clavier, et « Lancer le show » place le focus dessus ;
- le champ fichier du dashboard n'avait pas de libellé ;
- plusieurs `aria-label` étaient posés sur des `div` sans rôle
  (progression, légende, jauges, prochains événements, sections, chaîne) : ils
  ont reçu un rôle adapté (`progressbar`, `group`, `region`) ;
- le nom accessible du lien de marque ne contenait pas son texte visible.

## Blackout et arrêt d'urgence au clavier

Le test appuie sur `B` et vérifie l'état réel :

- depuis l'écran de show : `window.nightLight.settings.blackout` passe à `true`
  et la case `#chk-blackout` se coche, puis un second appui rétablit la lumière ;
- depuis le dashboard : le bouton `#blackout-toggle` passe en `aria-pressed`
  `true` avec le libellé « Blackout on », puis revient à `false`.

`B` est donc le moyen immédiat de tout couper, disponible sans traverser un
menu et sans dépendre de la souris. Les autres raccourcis de l'écran de show
restent `H` (rave), `C` (concert), `D` (overlay), `S` (show local), `F` (plein
écran) et `Échap` (annuler l'analyse).

## Photosensibilité et réduction des flashs

L'assistant de premier lancement contient un avertissement explicite
(« certaines personnes sont sensibles aux lumières clignotantes »), une case
« Réduire les flashs par défaut » et un rappel du blackout `B`. Le test vérifie
que ces trois éléments sont présents.

La préférence est enregistrée dans `reduceFlashes` et relue au démarrage de
l'écran de show. Le test lance l'API avec `REDUCE_FLASHES=1`, ouvre le show et
vérifie que `#chk-noflash` est cochée et que `window.nightLight.noflash` vaut
`true`. La réduction des flashs est donc appliquée, pas seulement affichée.

## Ce qui n'est pas testé automatiquement

- **La projection réelle** : le contraste mesuré concerne l'interface sur un
  écran de bureau. Sur un mur, la luminance dépend du projecteur, de la
  distance, de la lumière ambiante, de la couleur du mur et de la netteté.
  Aucun test ne peut garantir qu'un texte reste lisible dans une salle donnée.
  Le protocole manuel reste la mire de l'assistant (blanc plein écran, cible
  noire) et la vérification visuelle à la place réelle.
- **Le contenu dessiné dans le canvas** : le spectacle est une image, pas du
  texte DOM. `axe-core` ne peut pas y mesurer de contraste. Les scènes très
  sombres sont voulues et ne relèvent pas de WCAG.
- **Les textes sur fond translucide ou dégradé** (HUD du show, écran de dépôt) :
  `axe-core` les classe « non résolu » car le fond dépend du canvas et du flou
  d'arrière-plan. Le test ne les déclare ni conformes ni non conformes.
- **La fréquence réelle des flashs** : le test vérifie que le garde-fou
  « Sans flashs » est actif, pas la cadence lumineuse émise par le projecteur
  ni un seuil médical de photosensibilité. Aucune certification de sécurité
  médicale n'est apportée.
- **Les lecteurs d'écran réels** : aucun NVDA, JAWS, VoiceOver ou Orca n'est
  lancé dans l'environnement de test. Les rôles et noms accessibles sont
  vérifiés par `axe-core` et par inspection du DOM, ce qui ne remplace pas une
  annonce vocale réelle.

### Protocole manuel lecteur d'écran

À refaire lors d'un changement notable de structure, avec Orca (Linux), NVDA
(Windows) ou VoiceOver (macOS) :

1. ouvrir `/dashboard` et parcourir avec `Tab` puis les flèches du mode
   navigation : vérifier que chaque région annonce son titre (barre, actions
   principales, état du spectacle, morceau, audio, synchronisation) ;
2. vérifier que les boutons de profil annoncent leur état (`appuyé` / `non
   appuyé`) et que la touche `B` annonce le blackout ;
3. dans le formulaire de recherche, vérifier que Titre et Artiste sont annoncés
   avec leur libellé, et que les messages d'erreur sont lus (`role="alert"`) ;
4. ouvrir `/bienvenue`, vérifier que l'avertissement photosensibilité et la
   case « Réduire les flashs » sont lus au bon moment ;
5. sur l'écran de show, vérifier que le canvas du spectacle est annoncé comme
   image et que le HUD replié n'encombre pas la navigation.

## Dépendance ajoutée

`axe-core` (devDependency, MIT) est ajouté uniquement pour les tests. Il évite
de réimplémenter les règles ARIA et fournit un calcul de contraste éprouvé en
complément des mesures maison. Il n'est pas embarqué dans le build de
production.
