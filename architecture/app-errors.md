# Journal des erreurs — `app_errors` (migration 068)

Table **persistante** des erreurs importantes. Les logs Fly sont tronqués et
perdus au redémarrage : ici un admin retrouve le cas précis sans refaire le
calcul à la main.

| Colonne | Contenu |
|---|---|
| `scope` | domaine : `settlement`, `credit_merchant`, `payment_precheck`… |
| `code` | cause : `negative_margin`, `settlement_insert_failed`, `settlement_missing`, `delivery_price_mismatch`… |
| `message` | explication lisible, chiffres compris |
| `order_id`, `user_id`, `fastfood_id` | qui est concerné |
| `context` | données complètes (règlement calculé, livraison, paiement…) |
| `resolved`, `resolved_at`, `resolved_note` | suivi de la régularisation |

Écriture : `repos.appErrors.record({ scope, code, message, orderId, userId, fastFoodId, context })`
(`src/repositories/supabase/appErrors.repo.js`), best-effort : ne casse jamais
le flux appelant. Tout nouveau cas d'erreur grave s'y ajoute.

> ⚠️ Jusqu'au 15/11/2026, `repos.appErrors` n'était pas exporté par
> `repositories/index.js` : chaque `record` levait une TypeError (rien d'écrit,
> le flux appelant interrompu). Corrigé sur `dev`, à porter en prod.

Scope `order_payout` : versement automatique d'une commande livrée (boutique
WhatsApp, `wallet/orderPayout.service.js`) non parti ou échoué, à faire à la main.

Scope `order_cancel`, code `auto_cancel_no_payment_trace` : commande non livrée après
`order_auto_cancel_days` jours, **pas** annulée d'office car sa trace de paiement
(`pending_payments`, numéro du payeur) manque (`utils/orderAutoCancelJob.js`). Une alerte
par commande (`existsForOrder`). L'admin vérifie le paiement avant toute annulation.

Scope `whatsapp_ai` (28/12/2026) : un agent WhatsApp n'a pas pu répondre et a envoyé son message de
repli (`ai/agentLoop.js`) ; code `model_failed`, `empty_reply` ou `too_many_rounds`.

Lecture des cas ouverts :

```sql
select created_at, scope, code, message, order_id from app_errors
where resolved = false order by created_at desc;
```
