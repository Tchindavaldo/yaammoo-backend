// Compte chez un client dont le bonus dure plus longtemps que l'abonnement payé : demande un
// mois de plus à Qezaly, sur le même compte, avant la coupure. Le client ne change ni d'e-mail
// ni de compte. Utilisé par accountLifecycle.service. Doc : architecture/bonus-netflix.md.
const repos = require('../../repositories');
const { generateId } = require('../../repositories/idGen');
const qezaly = require('./qezaly.client');
const { deliverCredentials } = require('../bonus/deliverCredentials.service');

const db = repos.netflixAccounts;
const DAY_MS = 24 * 3600e3;
/** Qezaly ne réabonne un compte qu'à 7 jours ou moins de la fin. */
const RENEWABLE_MS = 7 * DAY_MS;
/** Remise à zéro la veille de la fin payée : le client ne peut plus relancer l'abonnement avec notre carte. */
const SECURE_BEFORE_MS = DAY_MS;
/** Écart entre un mois d'abonnement (28 à 31 jours) et un bonus de 30 jours : ne vaut pas un mois de plus. */
const SHORT_MONTH_MS = 3 * DAY_MS;
const CHECK_MS = 15 * 60e3;

const time = iso => new Date(iso).getTime();
const iso = ms => new Date(ms).toISOString();

exports.isRenewable = (account, now = Date.now()) => !account.paidUntil || time(account.paidUntil) - now <= RENEWABLE_MS;

/**
 * Fin du bonus de ce client, au plus tard la veille de la fin payée. Un mois payé pour lui seul
 * (`freshMonth`) vaut « 1 mois » même s'il compte 28 jours ; sinon le bonus garde toute sa durée et
 * l'abonnement sera prolongé.
 */
exports.bonusEnd = (bonusEndsAt, paidUntil, freshMonth) => {
  const lastEnd = iso(time(paidUntil) - SECURE_BEFORE_MS);
  if (!bonusEndsAt) return lastEnd;
  const missing = time(bonusEndsAt) - time(lastEnd);
  if (missing <= 0) return bonusEndsAt;
  return missing <= SECURE_BEFORE_MS + (freshMonth ? SHORT_MONTH_MS : 0) ? lastEnd : bonusEndsAt;
};

/** Prochain passage : le jour où l'abonnement devient prolongeable s'il finit trop tôt, sinon la fin du bonus. */
exports.nextUseCheck = (endsAt, paidUntil) => (time(paidUntil) >= time(endsAt) ? endsAt : iso(Math.min(time(endsAt), time(paidUntil) - RENEWABLE_MS)));

/** Le réabonnement a pu poser un nouveau mot de passe : le client le reçoit. */
async function syncPassword(account, view) {
  const request = await repos.bonusRequests.getById(account.requestId);
  const entry = request?.status?.[request.status.length - 1];
  if (entry?.status !== 'approved' || entry.rewardCredentials?.login !== view.email || entry.rewardCredentials.password === view.password) return;
  const bonus = await repos.bonus.getById(request.bonusId);
  if (bonus) await deliverCredentials(request, bonus, { ...entry.rewardCredentials, password: view.password }, 'qezaly');
}

/** @returns {Promise<'blocked'|undefined>} `blocked` : Netflix refuse la prolongation, l'administrateur doit agir */
exports.extendIfNeeded = async account => {
  if (!account.orderReference) {
    const next = exports.nextUseCheck(account.endsAt, account.paidUntil);
    if (time(next) > Date.now()) return void (await db.updateFrom(account.id, 'in_use', { nextCheckAt: next }));
    // Écrite avant l'appel : la même référence, renvoyée après une panne, ne débite pas deux fois.
    account = await db.updateFrom(account.id, 'in_use', { orderReference: generateId(), orderRequestedAt: null });
    if (!account) return;
  }

  let view;
  if (account.orderRequestedAt) view = await qezaly.getAccount(account.qezalyId);
  else {
    view = await qezaly.requestAccount({ reference: account.orderReference, accountId: account.qezalyId });
    if (!(await db.updateFrom(account.id, 'in_use', { orderRequestedAt: new Date().toISOString() }))) return;
  }

  const state = view.order?.state;
  if (state === 'blocked' || state === 'failed') return 'blocked';
  // Payé sans jour gagné : quelqu'un doit regarder, surtout pas redemander un mois.
  if (state === 'active' && time(view.paid_until) <= time(account.paidUntil)) return 'blocked';
  if (state !== 'active') return void (await db.updateFrom(account.id, 'in_use', { attempts: 0, nextCheckAt: iso(Date.now() + CHECK_MS) }));

  await syncPassword(account, view);
  await db.updateFrom(account.id, 'in_use', {
    paidUntil: view.paid_until,
    orderReference: null,
    orderRequestedAt: null,
    attempts: 0,
    alertedAt: null,
    nextCheckAt: exports.nextUseCheck(account.endsAt, view.paid_until),
  });
};
