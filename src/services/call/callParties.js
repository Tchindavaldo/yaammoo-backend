// ============================================================================
// callParties — qui parle à qui, et ce que chaque téléphone reçoit
// ============================================================================
const repos = require('../../repositories');
const { getOtpSettings } = require('../settings/settings.service');
const { normalizePhoneNumber } = require('../../utils/validator/validatePhoneNumber');
const { callPayload } = require('./callCredentials');

/** « Prénom Nom », ou chaîne vide : l'app affiche alors « Votre livreur » / « Votre client ». */
const displayName = identity =>
  [identity?.prenom, identity?.nom]
    .map(part => String(part || '').trim())
    .filter(Boolean)
    .join(' ');

/**
 * Nom montré pendant l'appel. Le client voit seulement « Votre livreur », jamais son nom
 * (décision du 24/12/2026) : le nom part vide. Le livreur voit le nom du client.
 */
const nameFor = (role, identity) => (role === 'driver' ? '' : displayName(identity));

/** Même repli que les autres messages quand la commande n'a pas encore de numéro lisible. */
const orderLabelOf = order => order.orderNumber || String(order.id).slice(-6).toUpperCase();

/**
 * Numéro (E.164) pour l'appel par téléphone, ou chaîne vide. Client : celui donné pour la
 * livraison, comme sur la fiche du livreur WhatsApp ; sinon celui du compte.
 */
const phoneOf = ({ order, role, identity, countryCode }) => {
  const contact = role === 'client' ? [order.delivery?.phone, order.userData?.phoneNumber] : [];
  for (const raw of [...contact, identity?.numero]) {
    const phone = normalizePhoneNumber(raw, countryCode);
    if (phone) return phone;
  }
  return '';
};

/**
 * La personne appelée, vue par l'appelant : `{ name, role, phone }`. `phone` reste vide si
 * le repli par téléphone est coupé (`call_phone_fallback_seconds` = 0).
 */
const calleeOf = async ({ order, calleeId, callerRole, settings }) => {
  const role = callerRole === 'driver' ? 'client' : 'driver';
  const [[identity], { defaultCountryCode }] = await Promise.all([repos.users.getUserIdentities([calleeId]), getOtpSettings()]);
  const phone = settings.phoneFallbackSeconds > 0 ? phoneOf({ order, role, identity, countryCode: defaultCountryCode }) : '';
  return { name: nameFor(role, identity), role, phone };
};

/** Ce que reçoit l'appelant : lui seul a le numéro de l'autre (repli par téléphone). */
const callerPayload = ({ call, order, callee, settings, exclusive }) => callPayload({ call, side: 'caller', userId: call.callerId, peer: callee, orderLabel: orderLabelOf(order), settings, exclusive });

/**
 * Ce que reçoivent les téléphones de l'appelé (push, ou `GET /call/incoming`).
 * @param {boolean} p.exclusive l'appelé n'a qu'un téléphone (voir callCredentials)
 */
const calleePayload = async ({ call, order, settings, exclusive }) => {
  const [identity] = await repos.users.getUserIdentities([call.callerId]);
  const peer = { name: nameFor(call.callerRole, identity), role: call.callerRole };
  return callPayload({ call, side: 'callee', userId: call.calleeId, peer, orderLabel: orderLabelOf(order), settings, exclusive });
};

module.exports = { nameFor,orderLabelOf, calleeOf, callerPayload, calleePayload };
