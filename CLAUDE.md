# Altitude : contexte permanent pour Claude Code

Altitude remplace YouTube pour Romain : une PWA installée sur iPhone qui propose, tous les 3 jours, une édition finie de vidéos choisies par un curateur Claude. Cahier des charges complet : il a été fourni à la création du projet ; ses règles durables sont reprises ici.

## Commandes

    npm run dev            # app en local (http://localhost:5173/altitude/)
    npm run build          # build de production dans dist/
    npm run check          # lint (Biome), types (tsc), tests (Vitest)
    npm run test:e2e       # Playwright, viewport iPhone 15
    npm run pipeline -- --dry-run --no-llm --data-dir <dépôt privé local>   # collecte sans modèle, pipeline/out/candidates.json
    npm run pipeline -- --dry-run --data-dir <dépôt privé local>            # passage complet sans publier
    ALTITUDE_CLI_LOCAL=1 npm run pipeline -- --dry-run --data-dir <...>     # idem sur la session claude locale (abonnement)
    npm run sources:resolve                  # handles YouTube -> channel_id (--web : sans clé, à confirmer)
    npm run library:propose / library:apply  # bibliothèque : propositions puis validation par Romain
    npm run import:subscriptions -- f.csv    # abonnements Takeout -> a_classer
    npm run edition0                         # reconstruit l'édition 0 (API YouTube si la clé existe)
    npm run screenshots                      # captures iPhone 15 dans docs/captures
    E2E_NETWORK=1 npm run test:e2e           # vrai lecteur YouTube (son coupé), vérifie l'absence d'erreur 153

Avant de pousser, vérifier l'arbre commité et pas seulement le dossier de travail : `npm run check`, `npm run typecheck` (trois tsconfig : app, node, e2e), `npm run build && npm run test:e2e`.

## Architecture

- `shared/schema.ts` : contrat zod unique (édition, bibliothèque, statut, événements, carnet). Toute évolution du format passe par là.
- `app/` : Preact + TypeScript, CSS natif, IndexedDB via `idb-keyval`, service worker généré au build (`app/sw.template.js`).
- `pipeline/src/` : un module par étape (collect, discover, enrich, filter, transcripts, curate, assemble, editorial, feedback, publish, library), point d'entrée `cli.ts`. Node 22 exécute le TypeScript directement : syntaxe effaçable uniquement (pas d'enum, pas de namespace, pas de propriétés de paramètre), imports relatifs avec l'extension `.ts`.
- `config/` : tout ce que Romain peut modifier à la main.
- `data/` : éditions publiées (publiques). `latest.json`, `library.json`, `status.json` sont copiés dans le site.
- Dépôt de données privé : événements de retour, carnet, `gouts.md`, synthèses. Son nom vient du secret `DATA_REPO` et des réglages de l'app.

## Règles qui doivent survivre aux sessions

- **Aucun tiret cadratin (U+2014) ni demi-cadratin (U+2013)**, nulle part : interface, textes générés, doc, code. `test/no-dashes.test.ts` échoue sinon. Dans le code, construire ces caractères avec `String.fromCharCode` ou `\u` plutôt que les écrire.
- **Zéro invention** : aucun identifiant de vidéo ou de chaîne, horodatage ou citation qui ne vienne de l'API YouTube ou du cahier des charges. `meilleur_passage` seulement à partir de chapitres ou d'une transcription réellement obtenus.
- **Secrets** : jamais dans le code, les logs ou la conversation. Donner à Romain la commande `gh secret set` à lancer lui-même (voir `docs/SECRETS.md`).
- **Modèle sur l'abonnement** : par défaut, tous les appels au modèle passent par la CLI Claude Code (`claude -p`, secret `CLAUDE_CODE_OAUTH_TOKEN`), jamais par l'API payante ; `ANTHROPIC_API_KEY` et `ANTHROPIC_AUTH_TOKEN` sont retirées de l'environnement de la CLI. L'API n'est utilisée qu'avec `curateur.fournisseur: api`. Jamais de bascule silencieuse d'un fournisseur à l'autre. Aucun test ne lance le vrai `claude` (runner injecté).
- **Dépôt public** : ne jamais y écrire le nom du dépôt de données privé, une URL privée, le nom d'un client ou prospect d'Altera, un chiffre interne ou un contact. La ligne « Pour Altera » reste générale.
- **Produit** : édition finie (jamais de défilement infini), aucune lecture automatique, iframe retirée dès l'événement ENDED, aucun chiffre de popularité affiché, titres sobres, aucune suggestion hors de l'édition (la page vidéo ne propose que la suite de l'édition), pas de notification ni de badge ni de série de jours.
- **Look** (choix de Romain, 14 décembre 2026) : esprit YouTube, thème clair par défaut (réglable), miniatures en couleur par défaut (réglables : couleur, désaturées, masquées), turquoise comme accent, logo bouton lecture turquoise (jamais le logo YouTube lui-même).
- **Curation** : seuils 7 (priorité, confiance, abonnement), 8 (découverte), 8 dans tous les cas pour le pilier Intériorité. Pénalités : putaclic, IA anxiogène sans analyse, hustle, pseudo-science, spiritualité commerciale, compilations. Exclusions : divertissement, Shorts, Blitzstream, extraits.
- **Langue** : interface en français avec tutoiement ; code, noms techniques et commentaires en anglais ; documentation pour Romain en français.
- **Sobriété** : moins de 100 Ko de JS compressé pour l'app (hors lecteur YouTube), pas de tracking, pas de police depuis un CDN, toute nouvelle dépendance justifiée dans `docs/DECISIONS.md`.
- **Décisions** : une ligne par décision dans `docs/DECISIONS.md`, avec la raison.
- **Son** : ne jamais lancer de lecture audible pendant un test ; le vrai lecteur ne se teste que dans Playwright avec `--mute-audio`.
- **Abonnements** : `docs/ABONNEMENTS_A_CLASSER.md` est ignoré par git (liste personnelle).
- **Phases** : à la fin de chaque phase, tests verts, commit, push, compte rendu de 5 lignes.
