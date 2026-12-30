// Bonus Netflix réclamé : réserve un compte Yaammoo pour ce client (compte déjà payé et libre,
// sinon compte libre à réabonner, sinon nouveau compte), puis lance la suite.
// Utilisé par claimBonus.service. Doc : architecture/bonus-netflix.md.
const repos = require('../../repositories');
const { generateId } = require('../../repositories/idGen');
const { isConfigured } = require('../../config/qezaly');
const { alertAdmins } = require('../whatsapp/admin/adminAlerts.service');
const { advanceAccount } = require('./accountLifecycle.service');

const DAY_MS = 24 * 3600e3;
/** Qezaly ne réabonne un compte qu'à 7 jours ou moins de la fin. */
const RENEWABLE_MS = 7 * DAY_MS;

/**
 * Livré tout seul : bonus Netflix de la plateforme. `status_view` en est exclu,
 * l'administrateur regarde d'abord la vidéo envoyée.
 */
exports.isAutomaticNetflix = bonus => isConfigured() && bonus.type === 'netflix' && !bonus.fastFoodId && bonus.requiresRewardCredentials === true && bonus.criteria?.kind !== 'status_view';

const left = (account, now) => (account.paidUntil ? new Date(account.paidUntil).getTime() - now : 0);

async function reserve(request, bonus) {
  const now = Date.now();
  const needed = (Number(bonus.claimDuration) || 30) * DAY_MS;
  const client = { status: 'preparing', requestId: request.id, userId: request.userId, bonusId: bonus.id, attempts: 0, alertedAt: null, nextCheckAt: new Date().toISOString() };

  // `updateFrom` ne réussit que pour un seul client : un compte pris entre-temps est passé.
  const free = await repos.netflixAccounts.listFree();
  for (const account of free.filter(a => left(a, now) >= needed)) {
    const taken = await repos.netflixAccounts.updateFrom(account.id, 'free', { ...client, orderReference: null });
    if (taken) return taken;
  }
  // Référence tirée au hasard : l'id de la réclamation contient celui du client.
  const order = { orderReference: generateId(), orderRequestedAt: null };
  for (const account of free.filter(a => left(a, now) <= RENEWABLE_MS)) {
    const taken = await repos.netflixAccounts.updateFrom(account.id, 'free', { ...client, ...order });
    if (taken) return taken;
  }
  return repos.netflixAccounts.create({ ...client, ...order });
}

/** N'attend pas et ne lève jamais : la réclamation reste valable, livrable à la main. */
exports.startNetflixBonus = async (request, bonus) => {
  try {
    const account = await reserve(request, bonus);
    await advanceAccount(account.id);
  } catch (e) {
    console.error(`❌ [NETFLIX] réclamation ${request.id} : ${e.message}`);
    await alertAdmins({
      source: 'netflix',
      who: 'Bonus Netflix',
      summary: 'un client a réclamé son bonus, mais aucun compte n’a pu être préparé',
      details: `Réclamation ${request.id}. Livrez les accès à la main. Erreur : ${e.message}`,
    });
  }
};
