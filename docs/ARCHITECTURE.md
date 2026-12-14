# Architecture d'Altitude

Plan d'une page, écrit en phase 0. Les choix détaillés et leurs raisons sont dans `DECISIONS.md`.

## Vue d'ensemble

Altitude est une PWA statique servie par GitHub Pages, alimentée par un pipeline qui tourne dans GitHub Actions. Il n'y a ni serveur ni base de données : tout est fichier JSON versionné.

```
YouTube (RSS, Data API v3) ──> pipeline (Actions, tous les jours, publie tous les 3 jours)
                                  │  collecte, découverte, enrichissement, filtre dur,
                                  │  chapitres, curation (Claude), assemblage, édito
                                  v
                         data/latest.json (dépôt public)  ──>  build Vite  ──>  GitHub Pages
                                                                                    │
                                   iPhone (PWA installée) <─────────────────────────┘
                                         │  retours, notes (API GitHub, jeton fin)
                                         v
                              dépôt de données privé (événements, carnet, goûts)
                                         │
                                         └──> relu par le pipeline au passage suivant
```

## Dépôts

- `ambrealison/altitude`, **public** : app, pipeline, configuration, éditions publiées. Le forfait GitHub n'a pas pu être lu (jeton sans scope `user`) ; la configuration à deux dépôts fonctionne quel que soit le forfait, et Pages sert de toute façon un site public.
- Un dépôt **privé** de données : événements de retour, carnet, goûts appris, synthèses. Son nom n'apparaît nulle part dans le dépôt public : il est donné au pipeline par le secret `DATA_REPO` et saisi une fois dans les réglages de l'app.

## Modules

| Dossier | Rôle |
|---|---|
| `shared/schema.ts` | Contrat zod unique : édition, bibliothèque, statut, événements de retour, carnet. Utilisé par l'app et le pipeline. |
| `config/` | Piliers, catégories, envies, sources, requêtes, filtres, réglages, prompts du curateur. Modifiable à la main. |
| `app/` | PWA Preact + TypeScript, CSS natif, IndexedDB (`idb-keyval`), service worker généré au build. |
| `pipeline/` | Node 22 + TypeScript exécuté directement (suppression des types native), sans base de données. |
| `data/` | Éditions publiées, bibliothèque validée, statut du dernier passage. |
| `.github/workflows/` | `ci.yml` (lint, types, tests, build, e2e), `deploy.yml` (Pages, appelable), `refresh.yml` (pipeline quotidien). |

## Flux d'un passage

1. `refresh.yml` tourne tous les jours à 04:17 UTC ; le pipeline ne fait rien si la dernière édition a moins de 70 heures.
2. Collecte RSS des chaînes, découverte par recherche (20 requêtes au plus), enrichissement `videos.list`.
3. Filtre dur (durée, Shorts, directs, catégories YouTube, mots-clés, chaînes exclues, déjà proposé, déjà vu ou noté « Bullshit »).
4. Chapitres et liens podcast extraits des descriptions, transcription au mieux.
5. Curation par lots avec Claude (sortie structurée validée par zod), assemblage déterministe, passe éditoriale. Par défaut, les appels passent par la CLI Claude Code sur l'abonnement de Romain (`pipeline/src/claude-cli.ts`) ; l'API Anthropic reste possible (`curateur.fournisseur: api`, `pipeline/src/provider.ts`).
6. Contrôles, écriture de `data/`, commit, puis déploiement appelé directement (pas de déclenchement par push).
7. En cas d'échec : `latest.json` intact, `status.json` en échec, issue « Rafraîchissement en échec ».

## Vie privée

Aucun traceur, aucune police externe, lecteur `youtube-nocookie.com`, CSP stricte. Les retours et notes ne quittent l'iPhone que vers le dépôt privé.
