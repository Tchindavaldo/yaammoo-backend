// À qui revient un restaurant qui a une boutique relais : à l'agent relais (il répond seul), ou
// encore au démarchage (chaque réponse est validée par l'administrateur) ? Et masquage de sa
// boutique s'il refuse. Utilisé par relayAgent, outreach/*, ai/voiceNotes.
// Doc : architecture/relay-shops.md (« Boutique au vrai nom, avant sa confirmation »).
const repos = require('../../repositories');
const { relayOfPhone } = require('./relayOutlets.service');

/**
 * Boutique relais dont l'AGENT RELAIS s'occupe, null sinon. Restaurant démarché en mode manuel qui
 * n'a pas encore confirmé : null (le démarchage garde la conversation), sauf commande en cours,
 * que seul l'agent relais sait traiter.
 */
exports.relayAgentShop = async phone => {
  const relay = await relayOfPhone(phone).catch(() => null);
  if (relay?.status !== 'alias') return null;
  const c = await repos.waOutreach.get(phone).catch(() => null);
  if (!c || c.mode !== 'manual' || !c.firstSentAt || c.menuConsentAt) return relay;
  const open = await repos.relayOrders.listByPhone(phone, ['sent', 'confirmed'], 1);
  if (open.length) return relay;
  // Demande de disponibilité posée par l'agent relais (dishChoice) : c'est lui qui lit la réponse.
  const { openForRelayPhone } = require('../order/dishChoice/dishAsks.service');
  return (await openForRelayPhone(phone).catch(() => [])).length ? relay : null;
};

/**
 * STOP ou refus : sa boutique relais disparaît de l'app ; un point de vente secondaire ne reçoit
 * plus de commandes, la boutique reste. Renvoie true si une boutique est masquée.
 */
exports.hideRelayShop = async phone => {
  const outlet = await repos.relayOutlets.getActiveByPhone(phone);
  if (outlet) await repos.relayOutlets.deactivate(outlet.id);
  const relay = await repos.relayShops.getByPhone(phone);
  if (relay?.status !== 'alias') return false;
  const { getHiddenFastfoodIds, KEYS } = require('../settings/settings.service');
  const { patchSetting } = require('../settings/patchSetting.service');
  const ids = await getHiddenFastfoodIds();
  if (ids.has(relay.fastFoodId)) return true;
  const r = await patchSetting(KEYS.HIDDEN_FASTFOOD_IDS, [...ids, relay.fastFoodId]);
  if (r.status !== 200) throw new Error(r.message);
  return true;
};
