# Altitude : contexte permanent pour Claude Code

Altitude remplace YouTube pour Romain : une PWA installée sur iPhone qui propose, tous les 3 jours, une édition finie de vidéos choisies par un curateur Claude. Cahier des charges complet : il a été fourni à la création du projet ; ses règles durables sont reprises ici.

## Commandes

    npm run dev            # app en local (http://localhost:5173/altitude/)
    npm run build          # build de production dans dist/
    npm run check          # lint (Biome), types (tsc), tests (Vitest)
    npm run test:e2e       # Playwright, viewport iPhone 15
    npm run pipeline -- --dry-run --no-llm   # collecte sans modèle, écrit pipeline/out/candidates.json
    npm run pipeline -- --dry-run            # passage complet sans publier
    npm run sources:resolve                  # handles YouTube -> channel_id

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
- **Dépôt public** : ne jamais y écrire le nom du dépôt de données privé, une URL privée, le nom d'un client ou prospect d'Altera, un chiffre interne ou un contact. La ligne « Pour Altera » reste générale.
- **Produit** : édition finie (jamais de défilement infini), aucune lecture automatique, iframe retirée dès l'événement ENDED, aucun chiffre de popularité affiché, titres sobres, pas de miniatures par défaut, pas de notification ni de badge ni de série de jours.
- **Curation** : seuils 7 (priorité, confiance, abonnement), 8 (découverte), 8 dans tous les cas pour le pilier Intériorité. Pénalités : putaclic, IA anxiogène sans analyse, hustle, pseudo-science, spiritualité commerciale, compilations. Exclusions : divertissement, Shorts, Blitzstream, extraits.
- **Langue** : interface en français avec tutoiement ; code, noms techniques et commentaires en anglais ; documentation pour Romain en français.
- **Sobriété** : moins de 100 Ko de JS compressé pour l'app (hors lecteur YouTube), pas de tracking, pas de police depuis un CDN, toute nouvelle dépendance justifiée dans `docs/DECISIONS.md`.
- **Décisions** : une ligne par décision dans `docs/DECISIONS.md`, avec la raison.
- **Phases** : à la fin de chaque phase, tests verts, commit, push, compte rendu de 5 lignes.
