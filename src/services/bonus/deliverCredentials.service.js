// ============================================================================
// deliverCredentials — Remise des accès d'une réclamation (Netflix, clé…)
// ============================================================================
// Appelé par rewardCredentialsBonus.service (à la main, autorisation déjà vérifiée) et par
// services/netflix/ (automatique). Passe l'entrée en `approved`, délivre le code, prévient le
// client par socket (`bonus.reward_credentials`, rejoué s'il est hors ligne) et par push.
//
// ⚠️ Le solde a DÉJÀ été décrémenté au claim (cf. claimBonus.service) : la livraison ne
// touche pas aux `consumedOrderIds`.
// ============================================================================
const repos = require('../../repositories');
const { getIO } = require('../../socket');
const { reliableEmit } = require('../../utils/reliableEmit');
const { generateBonusCode } = require('./bonusCode.util');
const { deriveRequestState, expiresAtOf } = require('./enrichBonusForUser');
const { notifyBonusUser } = require('./notifyBonusUser');

/**
 * @param {Object} request bonus_request à livrer
 * @param {Object} bonus
 * @param {Object} rewardCredentials
 * @param {string} sentBy uid de l'administrateur ou du marchand, `qezaly` si automatique
 * @param {string} [endsAt] fin réelle des accès, si elle ne vaut pas « départ + durée du bonus »
 * @returns {Promise<{ payload: Object, isCorrection: boolean }|null>} null : rien à livrer
 */
exports.deliverCredentials = async (request, bonus, rewardCredentials, sentBy, endsAt) => {
  // Cible : la dernière entrée en attente. À défaut, la dernière déjà livrée —
  // corriger/compléter des identifiants après coup est un besoin réel (ex. un
  // bonus passé `requiresProfile` alors que d'anciennes livraisons n'ont pas de
  // profil), sans quoi il faudrait re-livrer et invalider le code du user.
  const entries = Array.isArray(request.status) ? [...request.status] : [];
  const statuses = entries.map(e => e && e.status);
  const index = statuses.lastIndexOf('pending');
  const updateIndex = index !== -1 ? index : statuses.lastIndexOf('approved');
  if (updateIndex === -1) return null;
  // Mise à jour d'accès déjà remis au user (vs première livraison).
  const isCorrection = index === -1;

  const now = new Date().toISOString();
  const code = request.code || generateBonusCode();

  entries[updateIndex] = {
    ...entries[updateIndex],
    status: 'approved',
    rewardCredentials,
    credentialsSentAt: now,
    credentialsSentBy: sentBy,
    // Départ de la validité : le user n'a rien à utiliser avant d'avoir reçu
    // ses accès, donc la fenêtre court depuis la livraison et non depuis le
    // claim. Figé à la PREMIÈRE livraison (`??`) : une correction ultérieure
    // des identifiants ne doit pas prolonger la fenêtre.
    validityStartsAt: entries[updateIndex]?.validityStartsAt ?? now,
    ...(endsAt ? { validityEndsAt: endsAt } : {}),
  };

  // Sur une correction, le user a pu déjà consommer des utilisations : on
  // préserve ses compteurs (les remettre à zéro lui rendrait des usages).
  const usage = isCorrection ? { code, usageCount: request.usageCount ?? 0, redeemed: request.redeemed ?? false } : { code, usageCount: 0, redeemed: false };

  const saved = await repos.bonusRequests.updateUsage(request.id, usage, entries);
  const finalState = deriveRequestState(saved);

  // Strictement ce qui change : la réclamation passe en `approved` et les
  // identifiants deviennent disponibles.
  const payload = {
    bonusId: request.bonusId,
    requestId: request.id,
    requestStatus: finalState.requestStatus,
    code: finalState.code,
    rewardCredentials,
    // `claimedAt` n'existe qu'à partir de l'approbation : au claim la
    // réclamation était `pending`, donc le front ne l'a jamais reçue.
    claimedAt: finalState.claimedAt,
    // Départ réel de la validité = cette livraison (figé si correction).
    startsAt: finalState.startsAt,
    expiresAt: expiresAtOf(finalState, bonus.claimDuration),
  };

  // Room nommée par l'uid, sans préfixe (cf. CLAUDE.md / socket.js).
  // `reliableEmit` (et non un emit nu) : la livraison des accès est le moment
  // où le bonus devient réellement utilisable. Un user hors ligne à cet instant
  // ne recevrait jamais l'event et resterait sur une réclamation `pending`
  // jusqu'à son prochain GET. L'event est donc persisté et rejoué au join_user.
  try {
    await reliableEmit(getIO(), request.userId, 'bonus.reward_credentials', { data: payload });
  } catch (err) {
    console.error('deliverCredentials: émission socket échouée (non bloquant):', err.message);
  }
  // Le user possède déjà les accès sur une correction : annoncer une nouvelle
  // livraison serait trompeur.
  await notifyBonusUser(request.userId, isCorrection ? { title: 'Bonus mis à jour', body: `Vos accès « ${bonus.name} » ont été mis à jour.` } : { title: 'Bonus disponible', body: `Vos accès « ${bonus.name} » sont disponibles.` });

  return { payload, isCorrection };
};
