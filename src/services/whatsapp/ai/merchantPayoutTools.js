// Outils « numéro de paiement » de l'agent IA du MARCHAND WhatsApp : enregistrer et valider le
// numéro OM / MoMo de la boutique (même flux que le livreur : celui d'où il écrit est validé
// sans code, un autre reçoit un code SMS). Tant qu'il manque, agentTools.js bloque tous les
// autres outils. `ctx` = { phone, shops, owner (compte du propriétaire), payoutReady, flags }.
// Doc : architecture/whatsapp-ai.md (« Numéro de paiement de la boutique »).
const { fn } = require('./agentLoop');
const { sendText } = require('../merchantChannel');
const accounts = require('../driver/driverAccounts.service');
const { ASK } = require('../merchantPayout');

exports.NAMES = ['register_payout_number', 'verify_payout_number'];
exports.BLOCKED = `Numéro Orange Money / MTN MoMo de la boutique pas encore validé : rien d'autre n'est possible avant. Demande-le au marchand (register_payout_number). ${ASK}`;

exports.definitions = [
  fn(
    'register_payout_number',
    "Enregistre le numéro Orange Money / MTN MoMo de la boutique. Sans numéro : celui d'où le marchand écrit, validé tout de suite. Avec un autre numéro : Yaammoo envoie un code par SMS à ce numéro, que le marchand renvoie ici (verify_payout_number).",
    { telephone: { type: 'string', description: "Numéro OM / MoMo s'il est différent de son numéro WhatsApp" } }
  ),
  fn('verify_payout_number', 'Vérifie le code SMS reçu sur le numéro Orange Money / MTN MoMo de la boutique, et valide ce numéro.', { telephone: { type: 'string' }, code: { type: 'string' } }, ['telephone', 'code']),
];

const billUserOf = ctx => ctx.shops[0]?.userId || null;

exports.handlers = {
  register_payout_number: async (ctx, { telephone }) => {
    if (!ctx.owner) return { error: 'Compte de la boutique introuvable.' };
    const r = await accounts.registerPayoutNumber({ driverUser: ctx.owner, fromPhone: ctx.phone, phone: telephone, billUserId: billUserOf(ctx) });
    if (!r.ok) return { error: r.message };
    await sendText(ctx.phone, r.message);
    if (r.verified) ctx.payoutReady = true;
    ctx.flags.replied = true;
    return { ok: true, valide: !!r.verified, codeEnvoye: !!r.codeSent, info: r.message };
  },

  verify_payout_number: async (ctx, { telephone, code }) => {
    if (!ctx.owner) return { error: 'Compte de la boutique introuvable.' };
    const r = await accounts.verifyPayoutCode({ driverUser: ctx.owner, fromPhone: ctx.phone, phone: telephone, code, billUserId: billUserOf(ctx) });
    if (!r.ok) return { error: r.message };
    await sendText(ctx.phone, r.message);
    ctx.payoutReady = true;
    ctx.flags.replied = true;
    return { ok: true, valide: true, info: r.message };
  },
};
