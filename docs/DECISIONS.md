# Décisions

Une ligne par décision, avec la raison.

- 2026-12-14 : deux dépôts (public pour l'app et les éditions, privé pour les données), car le forfait GitHub n'est pas lisible avec le jeton actuel et Pages publie de toute façon un site public, même depuis un dépôt privé hors Enterprise.
- 2026-12-14 : le nom du dépôt privé n'est écrit nulle part dans le dépôt public (secret `DATA_REPO`, champ des réglages de l'app), pour ne jamais exposer l'existence ni l'adresse d'un dépôt privé.
- 2026-12-14 : Preact plutôt que JavaScript sans framework : 4 Ko compressés, des composants lisibles pour une dizaine d'écrans.
- 2026-12-14 : Biome pour le lint et le formatage : une seule dépendance de développement au lieu d'ESLint et de ses greffons.
- 2026-12-14 : le pipeline est exécuté directement par Node 22 (suppression native des types TypeScript), sans `tsx` ni compilation ; `erasableSyntaxOnly` dans tsconfig garantit la compatibilité.
- 2026-12-14 : schéma zod partagé dans `shared/schema.ts` (dossier absent de l'arborescence du cahier des charges), pour que l'app et le pipeline valident exactement le même format.
- 2026-12-14 : catégories et envies validées par le pipeline contre `config/*.yaml`, mais tolérées par l'app : modifier un YAML ne casse jamais l'affichage.
- 2026-12-14 : service worker écrit à la main et généré au build (liste de précache et version calculées), sans Workbox.
- 2026-12-14 : CSP injectée seulement au build, car le serveur de développement de Vite a besoin de websockets.
- 2026-12-14 : `style-src 'unsafe-inline'` ajouté à la CSP pour les largeurs des barres de progression ; aucun script en ligne n'est autorisé.
- 2026-12-14 : sortie du curateur en « structured outputs » (`output_config.format` avec un schéma zod) au lieu d'un outil forcé : Sonnet 5.5 et Opus 5.5 refusent `tool_choice` forcé (erreur 400).
- 2026-12-14 : notation des candidats avec `claude-sonnet-5-5` en effort `low` (classification), passe éditoriale avec `claude-opus-5-5` en effort `medium` ; tarifs vérifiés le 14 décembre 2026 (2 et 10 dollars, 4 et 20 dollars par million de jetons).
- 2026-12-14 : tirets cadratins et demi-cadratins des titres YouTube remplacés à l'ingestion (virgule ou trait d'union), pour que le test anti-tirets couvre aussi `data/`.
- 2026-12-14 : 80,000 Hours n'a qu'une entrée dans `sources.yaml` (priorité), le curateur choisissant le pilier épisode par épisode.
