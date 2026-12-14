# Secrets du rafraîchissement

Le workflow `refresh.yml` lit cinq secrets du dépôt `ambrealison/altitude`. Aucun n'est écrit dans le code, les journaux ou la conversation : tu les crées toi-même avec `gh secret set`, qui te demande la valeur sans l'afficher (colle-la puis appuie sur Entrée).

Le dépôt est public, ses journaux GitHub Actions aussi : GitHub masque automatiquement la valeur des secrets dans les journaux, et le pipeline n'y écrit que des comptes (jamais tes notes ni tes retours).

## 1. YOUTUBE_API_KEY (obligatoire)

Sert à connaître la durée, la catégorie et l'état des vidéos (le flux RSS ne les donne pas) et à la recherche.

1. Ouvre https://console.cloud.google.com et crée un projet (menu des projets en haut, « Nouveau projet », nom « Altitude »).
2. Dans « API et services », puis « Bibliothèque », cherche « YouTube Data API v3 » et clique sur « Activer ».
3. Dans « API et services », puis « Identifiants », clique sur « Créer des identifiants », puis « Clé API ».
4. Ouvre la clé créée (« Modifier la clé API ») :
   - « Restrictions relatives aux applications » : laisse « Aucune » (GitHub Actions n'a pas d'adresse IP fixe) ;
   - « Restrictions relatives aux API » : choisis « Restreindre la clé » et coche seulement « YouTube Data API v3 » ;
   - clique sur « Enregistrer ».
5. Copie la clé, puis lance :

```sh
gh secret set YOUTUBE_API_KEY --repo ambrealison/altitude
```

Quota : 10 000 unités par jour. Un passage consomme environ 2 100 unités (20 recherches à 100 unités, le reste à 1 unité par lot de 50 vidéos). `npm run library:propose` en consomme environ 2 300, une seule fois.

Pour tester en local sans laisser la clé dans l'historique du terminal :

```sh
read -s YOUTUBE_API_KEY && export YOUTUBE_API_KEY
npm run pipeline -- --dry-run --no-llm
```

## 2. ANTHROPIC_API_KEY (recommandé)

Sert au curateur (notation des vidéos, édito, synthèse du mois). Sans elle, le pipeline publie une édition de secours sans modèle. La facturation est à l'usage, distincte de ton abonnement Claude.

1. Ouvre https://console.anthropic.com et connecte-toi.
2. Dans « Settings », puis « Billing », ajoute des crédits prépayés.
3. Dans « Settings », puis « Limits », fixe une limite de dépense mensuelle (par exemple 20 dollars) : le pipeline signale déjà une projection au delà de 15 dollars par mois.
4. Dans « Settings », puis « API keys », clique sur « Create Key », nomme-la « altitude-github » et copie-la (elle ne sera plus affichée).
5. Lance :

```sh
gh secret set ANTHROPIC_API_KEY --repo ambrealison/altitude
```

## 3. DATA_REPO (obligatoire pour les retours)

Le nom de ton dépôt de données privé, sous la forme `<compte>/<dépôt-privé>`. Il n'est écrit nulle part dans ce dépôt public : seul ce secret le connaît.

```sh
gh secret set DATA_REPO --repo ambrealison/altitude
```

Colle `<compte>/<dépôt-privé>` (le vrai nom) quand la commande le demande. Sans ce secret, le rafraîchissement tourne sans retours ni goûts appris, et le dit dans le résumé du job.

## 4. DATA_REPO_TOKEN (obligatoire pour les retours)

Un jeton GitHub à granularité fine, limité à ton dépôt de données privé, distinct de celui que tu saisis dans l'app.

1. Ouvre https://github.com/settings/personal-access-tokens/new (Settings, Developer settings, Personal access tokens, Fine-grained tokens, « Generate new token »).
2. « Token name » : `altitude-pipeline` ; « Expiration » : la durée la plus longue que tu acceptes (note la date pour le renouveler).
3. « Resource owner » : ton compte.
4. « Repository access » : « Only select repositories », puis choisis ton dépôt de données privé, et lui seul.
5. « Permissions », puis « Repository permissions » : « Contents » en « Read and write » (« Metadata » passe en lecture seule automatiquement). Rien d'autre.
6. Clique sur « Generate token », copie-le, puis lance :

```sh
gh secret set DATA_REPO_TOKEN --repo ambrealison/altitude
```

Quand le jeton expire, le passage échoue et l'issue « Rafraîchissement en échec » s'ouvre : refais les étapes 1 à 6.

## 5. CONFIDENTIAL_TERMS (facultatif)

Une liste de termes, séparés par des virgules, qui ne doivent jamais apparaître dans une édition publique (noms de prospects, chiffres internes, noms de code). La vérification ignore la casse : une vidéo dont le titre sobre, la note ou la ligne « Pour Altera » contient l'un de ces termes est écartée, et l'édition est bloquée si l'édito en contient un.

```sh
gh secret set CONFIDENTIAL_TERMS --repo ambrealison/altitude
```

Colle par exemple `terme un, terme deux` quand la commande le demande. N'écris cette liste nulle part ailleurs.

## Vérifier

```sh
gh secret list --repo ambrealison/altitude
gh workflow run refresh.yml --repo ambrealison/altitude -f dry_run=true
gh run watch --repo ambrealison/altitude
```

Le premier essai (`dry_run`) ne publie rien : l'édition proposée s'affiche dans le résumé du job. Pour forcer une vraie édition avant les 70 heures : `gh workflow run refresh.yml --repo ambrealison/altitude -f force=true`.

Si GitHub a désactivé le workflow planifié (60 jours sans activité sur le dépôt), réactive-le avec :

```sh
gh workflow enable refresh.yml --repo ambrealison/altitude
```
