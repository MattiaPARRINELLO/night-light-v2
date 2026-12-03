# AGENTS.md

Night Light : light show musical. Analyse audio côté serveur (Python/FastAPI,
librosa) et spectacle Canvas 2D dans le navigateur (TypeScript/Vite/Bun),
synchronisé sur `audio.currentTime`. La sortie est projetée sur un mur : un
changement visuel change aussi la lumière de la salle.

## Commandes

```bash
bun install && uv sync        # dépendances (une fois)
bun run check                 # tout : types, lint, tests (s'arrête au premier échec)
bun run dev                   # serveur dev + Vite (http://127.0.0.1:8787)
bun run build                 # build de production dans dist/
```

Détail des vérifications :

```bash
bun run typecheck             # tsc --noEmit
bun run lint                  # oxlint (TS) + ruff (Python)
bun run test                  # tsc + bun test tests + uv run pytest tests
```

Les vérifications navigateur (`bun run check:browser`, `check:sync`,
`check:dashboard`, etc.) exigent un `bun run build` préalable (l'API sert
`dist/`) et un `.venv` (les scripts lancent `.venv/bin/uvicorn`), plus
`bunx playwright install chromium`. Elles écrivent des captures dans `tests/`.

Lancer un service web local via Portless, pas en retenant un port :
`bun run web` (alias `https://nightlight.localhost`). `bun run dev` passe déjà
par le proxy Vite.

## Architecture

- `server/` : API FastAPI. Entrées `main.py`, `__main__.py` (CLI). Modules :
  `analysis.py` (librosa), `structure.py`, `retrieve/` (Deezer/streamrip),
  `queue/`, `playback_position.py`, `lyrics/`, `system/`, `config.py`, `store.py`.
- `src/browser/` : orchestration DOM et boucle d'affichage (`app.ts` et ses
  modules `app-*.ts`), audio, UI, backend de rendu.
- `src/core/` : cœur pur. `show.ts` construit le plan du spectacle à partir du
  temps musical, `render.ts` peint une frame. Interdit : état accumulé, dérive,
  aléa non déterministe. `families/` contient les familles de scènes,
  `liveDirector.ts` / `livePlan.ts` l'univers DMX. Un rendu identique au même
  `currentTime` doit produire la même image.
- `src/dashboard/` : tableau de bord. `src/effects/` : page d'effets.
  `src/shared/` : contrat du canal de contrôle WebSocket.
- `tests/` : `unit/` (Bun + pytest), `e2e/` (Playwright), `support/`,
  `fixtures/`, `metrics/`, `snapshots/`.

## Conventions

- **Langue** : code, commentaires, tests, commits en français.
- **Commits** : Conventional Commits, un commit par unité cohérente
  (`feat:`, `fix:`, `refactor:`, `test:`, `docs:`, `chore:`, `ci:`).
- **Tests** : toute correction de comportement vient avec un test de
  non-régression.
- **Style** : `.editorconfig`, ruff `line-length = 100`, `select = E,F,I,UP,B,SIM`.
- **Pureté du cœur** : `src/core/` reste une fonction pure du temps musical.
  Vérifié par `tests/unit/render-purity.test.ts` et les tests de propriétés.
- **Métriques** : pour un changement visuel, comparer avant/après avec
  `bun run measure --label ...` puis `bun run compare-metrics`, pas à l'œil seul.
- **Secrets** : jamais dans le dépôt. `DEEZER_ARL` en variable d'environnement
  uniquement. Ne pas logger de clé ni de token.
- **Réseau** : le serveur n'a aucune authentification. `HOST` non local est
  refusé sauf `ALLOW_NETWORK=1` (voir `server/config.py`). Ne pas contourner.

## Documentation

`README.md` (contrat du spectacle, plateformes), `docs/testing.md` (harnais de
métriques, corpus), `docs/metrics/README.md` (champs mesurés), `CONTRIBUTING.md`
(process de contribution).
