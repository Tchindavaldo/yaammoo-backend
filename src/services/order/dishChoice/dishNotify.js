// ============================================================================
// dishChoice/dishNotify — Notifications au client : plats proposés, délai passé
// ============================================================================
// startChoice : interroge les restaurants puis envoie LA notification (image des 3 photos).
//   La ligne est prise en base avant l'envoi (`notified_at`) : une seule notification, même si
//   le job et l'ouverture se croisent. Sert aussi aux propositions d'essai (`trial`).
// Utilisé par openChoice, dishChoice.service et utils/relayOrdersJob (reprise).
// ============================================================================
const repos = require('../../../repositories');
const { notifyOrderEvent } = require('../../notification/helpers/notifyOrderEvent');
const { dishesImage } = require('./dishImage');
const { emitChoice } = require('./choiceView');

/** « 12:50 », heure du Cameroun. */
const hourOf = at => new Date(at).toLocaleTimeString('fr-FR', { timeZone: 'Africa/Douala', hour: '2-digit', minute: '2-digit' });
exports.hourOf = hourOf;

exports.startChoice = async choice => {
  const taken = await repos.dishChoices.update(choice.id, { notifiedAt: new Date().toISOString() }, { fromState: 'open', unnotified: true });
  if (!taken) return;
  if (!taken.trial) await require('./dishAsks.service').askRestaurants(taken).catch(e => console.error(`❌ [dishChoice] demandes ${taken.id} : ${e.message}`));

  const shown = taken.options.slice(0, 3);
  const imageUrl = taken.imageUrl || (await dishesImage(taken.id, shown.map(o => o.image)));
  const fresh = (imageUrl && (await repos.dishChoices.update(taken.id, { imageUrl }))) || taken;
  await emitChoice(fresh);
  await notifyOrderEvent({
    targetUserId: fresh.userId,
    type: 'dish_choice',
    title: `${fresh.previous?.shopName || 'Le restaurant'} ne peut pas préparer votre commande`,
    body: `Choisissez un autre plat, la différence vous est remboursée. Ou annulez : vous êtes remboursé en entier. Répondez avant ${hourOf(fresh.expiresAt)}.`,
    orderId: fresh.orderId || '',
    route: '/(tabs)/notifications',
    stored: { choiceId: fresh.id, ...(fresh.orderId ? { orderId: fresh.orderId } : {}), ...(imageUrl ? { imageUrl } : {}) },
  });
};

/** Le client n'a pas répondu, ou plus aucun plat n'est possible : remboursé. */
exports.notifyRefunded = async (choice, { noDish = false } = {}) => {
  await notifyOrderEvent({
    targetUserId: choice.userId,
    type: 'order_cancel_by_merchant',
    title: `Commande annulée à ${hourOf(Date.now())}`,
    body: `${noDish ? 'Plus aucun plat proche n’est disponible.' : 'Vous n’avez pas répondu à temps.'} Vous êtes remboursé en entier : ${choice.budget} FCFA, sur le numéro qui a payé.`,
    orderId: choice.orderId,
    route: '/(tabs)/notifications',
    stored: { choiceId: choice.id, orderId: choice.orderId },
  });
};
