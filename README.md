# Altitude

Mon YouTube qui me tire vers le haut. Tous les trois jours, une **édition finie** de vidéos choisies par un curateur (Claude), à parcourir selon mon envie du moment et le temps que j'ai. Pas de Shorts, pas de page d'accueil algorithmique, pas de lecture automatique, pas de chiffres de popularité. Quand j'ai tout vu, l'app me le dit.

App : https://ambrealison.github.io/altitude/

## Installer sur l'iPhone

Ouvre l'adresse dans Safari, touche **Partager**, puis **Sur l'écran d'accueil**, puis **Ajouter**. Procédure complète et vérifications : [docs/INSTALL_IPHONE.md](docs/INSTALL_IPHONE.md).

À la première ouverture de l'app installée, saisis dans les réglages le nom de ton dépôt de données privé et ton jeton GitHub (voir [docs/SECRETS.md](docs/SECRETS.md)) : c'est ce qui envoie tes retours au pipeline et affiche ton carnet sur tous tes appareils.

## Comment ça marche

1. Chaque jour à 04:17 UTC, le workflow `refresh.yml` regarde la date de la dernière édition. Si elle a moins de 70 heures, il s'arrête.
2. Sinon il collecte les vidéos récentes des chaînes de `config/sources.yaml` (flux RSS, gratuits), en découvre d'autres par recherche (`config/queries.yaml`), récupère leurs détails via l'API YouTube, applique le filtre dur (`config/filters.yaml`), puis fait noter chaque candidate par Claude selon la grille de `config/curator.md` et tes goûts appris.
3. Un algorithme sans modèle assemble l'édition (environ 6 vidéos par pilier, contraintes de diversité), puis Claude écrit l'édito, choisit les 3 pistes et le joker.
4. L'édition est publiée dans `data/latest.json` et le site est redéployé.
5. Tes retours (vu, gardé, écarté, verdict, notes) partent de l'iPhone vers ton dépôt privé ; le passage suivant les lit, ajuste la confiance par chaîne et complète `gouts.md`.

## Modifier ce que l'app propose

| Je veux... | Fichier |
|---|---|
| Ajouter, retirer ou exclure une chaîne | `config/sources.yaml` (puis `npm run sources:resolve` pour trouver son identifiant) |
| Changer les catégories ou leurs libellés | `config/categories.yaml` |
| Changer les envies | `config/envies.yaml` |
| Bloquer un mot-clé ou une catégorie YouTube | `config/filters.yaml` |
| Changer la taille de l'édition, les seuils, les modèles, le budget | `config/settings.yaml` |
| Réécrire la consigne du curateur | `config/curator.md` et `config/editorial.md` |
| Corriger ce que le curateur a appris de moi | `gouts.md` dans le dépôt de données privé |

Une modification poussée sur `main` est prise en compte au passage suivant (et redéploie l'app si elle touche `config/`).

## Importer mes abonnements YouTube

1. Ouvre https://takeout.google.com avec ton compte Google.
2. Clique sur « Tout désélectionner », puis coche seulement « YouTube et YouTube Music ».
3. Clique sur « Toutes les données YouTube sont incluses », « Tout désélectionner », puis coche seulement « abonnements ».
4. « Étape suivante », garde « Exporter une fois » et le format .zip, puis « Créer une exportation ».
5. Télécharge l'archive reçue par e-mail et décompresse-la : le fichier est `Takeout/YouTube et YouTube Music/abonnements/abonnements.csv`.
6. Dans le dossier du projet : `npm run import:subscriptions -- "chemin/vers/abonnements.csv"`.

Chaque chaîne absente de `config/sources.yaml` y est ajoutée en `a_classer` (jamais utilisée tant que tu ne l'as pas classée) et une proposition de classement est écrite dans `docs/ABONNEMENTS_A_CLASSER.md`. Ce fichier liste tes abonnements : il reste en local, ne le pousse pas dans ce dépôt public si tu ne veux pas les montrer.

## Forcer une édition

Dans GitHub : onglet **Actions**, workflow **Rafraîchissement**, **Run workflow**. Coche `force` pour publier même si la dernière édition a moins de 70 heures, ou `dry_run` pour tout faire sans publier (l'édition s'affiche alors dans le résumé du job). Depuis le terminal :

    gh workflow run refresh.yml --repo ambrealison/altitude -f force=true
    gh workflow run refresh.yml --repo ambrealison/altitude -f dry_run=true

## Lire les coûts

Par défaut, le curateur tourne **sur ton abonnement Claude** (CLI Claude Code, secret `CLAUDE_CODE_OAUTH_TOKEN`) : rien n'est facturé à l'usage, les appels comptent seulement dans les limites de l'abonnement. Le choix se fait dans `config/settings.yaml` (`fournisseur: abonnement` ou `api` sous `curateur`) et chaque passage l'écrit dans son journal.

Chaque passage écrit dans `data/status.json` (champ `fournisseur`) et dans le résumé du job : unités de quota YouTube, jetons consommés, coût du passage et coût mensuel projeté. Sur l'abonnement, ce coût est un **équivalent API, couvert par l'abonnement** : un repère, pas une dépense, et il ne déclenche jamais d'alerte. Avec l'option API (`ANTHROPIC_API_KEY`), c'est une vraie dépense : au delà de 15 dollars par mois projetés, `alerte_cout` passe à `true` et le résumé le signale.

Sans le secret du fournisseur choisi, ou s'il échoue (jeton expiré, limite de l'abonnement atteinte, API indisponible), le pipeline publie une **édition de secours** sans modèle (chaînes prioritaires et de confiance uniquement), signalée dans l'édito. Il ne bascule jamais d'un fournisseur payant à l'autre.

## Tout arrêter

- Mettre en pause les éditions : Actions, workflow **Rafraîchissement**, menu « ... », **Disable workflow** (ou `gh workflow disable refresh.yml --repo ambrealison/altitude`).
- Couper le modèle : supprime le secret `CLAUDE_CODE_OAUTH_TOKEN` (le pipeline passe en mode de secours) ou révoque le jeton dans les réglages de ton compte Claude sur claude.ai.
- Avec l'option API, couper la dépense : supprime le secret `ANTHROPIC_API_KEY` ou révoque la clé dans la console Anthropic.
- Retirer le site : Settings, Pages, **Unpublish site**.
- Sur l'iPhone : supprime l'icône ; les données locales partent avec.

## Pour développer

    npm ci
    npm run dev            # app en local : http://localhost:5173/altitude/
    npm run check          # lint, types, tests unitaires (dont le test anti-tirets)
    npm run build && npm run test:e2e        # tests mobiles (viewport iPhone 15)
    npm run screenshots    # captures dans docs/captures/
    npm run edition0       # reconstruit l'édition 0 depuis YouTube

Le pipeline en local (avec tes clés dans l'environnement du terminal, jamais dans un fichier versionné) :

    npm run pipeline -- --dry-run --no-llm --data-dir <dossier-du-dépôt-privé>   # collecte et filtre, sans modèle
    npm run pipeline -- --dry-run --data-dir <dossier-du-dépôt-privé>            # passage complet, sans publier
    ALTITUDE_CLI_LOCAL=1 npm run pipeline -- --dry-run --data-dir <dossier-du-dépôt-privé>   # idem avec ta session claude locale

Architecture : [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Décisions : [docs/DECISIONS.md](docs/DECISIONS.md). Règles permanentes pour Claude Code : [CLAUDE.md](CLAUDE.md).
