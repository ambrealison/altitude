# Sources à vérifier

Généré par `npm run sources:resolve` (mode web) le 2026-12-14. Pour chaque ligne : corrige le `handle` dans `config/sources.yaml`, ou écris directement le `channel_id` (il commence par UC), puis relance la commande.

| Chaîne | Handle | Problème | Trouvé |
|---|---|---|---|
| The Good Food Institute | @GoodFoodInstitute | handle introuvable (404) ; identifiant repris de l'édition 0 (UCOGnJbUSyBdSfAfFg7ZucPA) |  |
| Rutger Bregman | @RutgerBregman | handle introuvable (404) |  |
| Founders Pledge | @FoundersPledge | handle introuvable (404) |  |
| Centre for Effective Altruism | @EffectiveAltruismVideos | handle introuvable (404) |  |
| Peter Singer | @PeterSinger | handle introuvable (404) ; identifiant repris de l'édition 0 (UC20JvMah3yzx8SthM5OOCzA) |  |
| Génération Do It Yourself | @GDIY | le handle mène à une autre chaîne (UCv3KQ4RAIA5usuCexANd5ow) ; identifiant repris de l'édition 0 (UCQ1ffXBtmuSbSxmaM363-eA) | gdiy |
| Conversations with Tyler | @ConversationswithTyler | handle introuvable (404) ; identifiant repris de l'édition 0 (UC_AnpBvnhXTcipgGEHLWoOg) |  |
| Epoch AI | @EpochAIResearch | handle introuvable (404) |  |
| France Culture | @franceculture | page de la chaîne : HTTP 403 ; identifiant repris de l'édition 0 (UCd5DKToXYTKAQ6khzewww2g) |  |
| Matthieu Ricard | @MatthieuRicard | handle introuvable (404) |  |
| Deconstructing Yourself (Michael Taft) | @DeconstructingYourself | handle introuvable (404) |  |
| Hermes Amāra Foundation (Rob Burbea) | @HermesAmaraFoundation | handle introuvable (404) |  |
| Leigh Brasington | @LeighBrasington | handle introuvable (404) |  |
| Jhourney | @jhourney | chaîne trouvée peu plausible (UCL_uHLH0f2A5Vo7aNtmAqEw) | Jony Jon |
| Stephen Batchelor | @StephenBatchelor | handle introuvable (404) |  |
| Christophe André | @ChristopheAndre | handle introuvable (404) |  |
| Metamoderna (Hanzi Freinacht) | @Metamoderna | chaîne trouvée peu plausible (UCYg1AtK-6ktYO5OSRDp8kyw) | cs mdn |
| Perspectiva (Jonathan Rowson) | @PerspectivaSociety | handle introuvable (404) |  |
| Jay Shetty Podcast | @JayShettyPodcast | handle introuvable (404) |  |

## À confirmer par l’API

49 identifiants ont été lus sur la page publique de la chaîne (`verifie: web`). Ils seront confirmés au prochain `npm run sources:resolve` lancé avec la clé `YOUTUBE_API_KEY`.
