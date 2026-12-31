// Vie d'un compte Netflix de Yaammoo : preparing -> in_use -> securing -> free (ou blocked).
// `advanceAccount` relit l'état chez Qezaly et fait l'étape suivante ; on peut l'appeler autant
// de fois que l'on veut. Appelé par assignAccount, accountEvents (webhook) et netflixAccountsJob.
// Doc : architecture/bonus-netflix.md.
const repos = require('../../repositories');
const qezaly = require('./qezaly.client');
const { extendIfNeeded, bonusEnd, nextUseCheck } = require('./extendAccount.service');
const { deliverCredentials } = require('../bonus/deliverCredentials.service');
const { computeExpiresAt } = require('../bonus/enrichBonusForUser');
const { notifyBonusUser } = require('../bonus/notifyBonusUser');
const { alertAdmins } = require('../whatsapp/admin/adminAlerts.service');

const MIN_MS = 60e3;
const HOUR_MS = 60 * MIN_MS;
const CHECK_MS = 15 * MIN_MS; // relecture si l'événement de Qezaly s'est perdu
const ALERTED_CHECK_MS = 6 * HOUR_MS;
const RETRY_MS = HOUR_MS;
const MAX_ATTEMPTS = 3;

const ENDED = { title: 'Votre bonus Netflix est terminé', body: 'Merci d’avoir commandé sur Yaammoo. Retrouvez vos prochains bonus dans l’application.' };

const UNREACHABLE = {
  preparing: 'un client attend son bonus, Qezaly ne répond pas',
  in_use: 'prolongation impossible pour le client en cours, Qezaly ne répond pas',
  securing: 'remise à zéro impossible, Qezaly ne répond pas',
};

const db = repos.netflixAccounts;
const at = ms => new Date(Date.now() + ms).toISOString();

const alert = (account, summary, details) => alertAdmins({ source: 'netflix', who: `Compte ${account.email || account.id}`, summary, details });

/** Une alerte par étape ; ensuite le compte est relu moins souvent. */
async function alertOnce(account, summary, details) {
  const sent = account.alertedAt ? null : await alert(account, summary, details);
  await db.updateFrom(account.id, account.status, {
    nextCheckAt: at(ALERTED_CHECK_MS),
    ...(sent ? { alertedAt: new Date().toISOString() } : {}),
  });
}

/** Accès remis au client : le compte est à lui jusqu'à la fin du bonus. */
async function handOver(account, view) {
  const request = await repos.bonusRequests.getById(account.requestId);
  const bonus = request && (await repos.bonus.getById(request.bonusId));
  const entry = request?.status?.[request.status.length - 1];
  // Déjà livré avec d'autres accès (à la main), ou réclamation effacée : le compte n'a servi à personne.
  const other = entry?.status === 'approved' && entry.rewardCredentials?.login !== view.email;
  if (!bonus || other) return release(account, view);

  // Déjà `approved` avec ces accès : étape reprise après une coupure, on ne prévient pas le client deux fois.
  const delivered = entry?.status === 'approved';
  const startsAt = delivered ? entry.validityStartsAt : new Date().toISOString();
  // Compte déjà entamé : le bonus garde toute sa durée, extendIfNeeded prolongera l'abonnement à temps.
  const ends = bonusEnd(computeExpiresAt(startsAt, bonus.claimDuration), view.paid_until, !!account.orderReference);
  // Cette fin est celle que l'app affiche : elle suit la date annoncée par Netflix.
  if (!delivered) await deliverCredentials(request, bonus, { login: view.email, password: view.password }, 'qezaly', ends);
  await db.recordUse({ requestId: request.id, accountId: account.id, userId: request.userId, bonusId: bonus.id, startsAt, endsAt: ends });
  await db.updateFrom(account.id, 'preparing', {
    status: 'in_use',
    email: view.email,
    paidUntil: view.paid_until,
    endsAt: ends,
    orderReference: null,
    orderRequestedAt: null,
    attempts: 0,
    alertedAt: null,
    nextCheckAt: nextUseCheck(ends, view.paid_until),
  });
}

const release = (account, view) =>
  db.updateFrom(account.id, account.status, {
    status: 'free',
    email: view.email,
    paidUntil: view.paid_until,
    requestId: null,
    userId: null,
    bonusId: null,
    endsAt: null,
    orderReference: null,
    orderRequestedAt: null,
    secureTaskId: null,
    attempts: 0,
    alertedAt: null,
  });

async function prepare(account) {
  let view;
  if (account.orderReference && !account.orderRequestedAt) {
    view = await qezaly.requestAccount({ reference: account.orderReference, accountId: account.qezalyId });
    account = await db.updateFrom(account.id, 'preparing', { qezalyId: view.account_id, email: view.email, orderRequestedAt: new Date().toISOString() });
    if (!account) return;
  } else {
    view = await qezaly.getAccount(account.qezalyId);
  }

  const state = account.orderReference ? view.order?.state : 'active';
  if (state === 'active') return handOver(account, view);
  if (state === 'blocked' || state === 'failed') {
    const request = await repos.bonusRequests.getById(account.requestId);
    // Client servi à la main entre-temps : plus d'urgence. Compte réparé plus tard = compte libre.
    if (!request?.status?.some(e => e?.status === 'pending')) return db.updateFrom(account.id, 'preparing', { nextCheckAt: at(ALERTED_CHECK_MS) });
    return alertOnce(
      account,
      'Netflix bloque l’ouverture ou le réabonnement de ce compte',
      'Un client attend son bonus. Reprenez la commande dans Qezaly : dès qu’elle est active, ses accès partent tout seuls. Sinon, livrez-lui des accès à la main.'
    );
  }
  await db.updateFrom(account.id, 'preparing', { attempts: 0, nextCheckAt: at(CHECK_MS) });
}

/** Client en cours : l'abonnement est prolongé s'il finit avant son bonus. */
async function use(account) {
  if ((await extendIfNeeded(account)) !== 'blocked') return;
  const last = new Date(account.paidUntil).toLocaleDateString('fr-FR', { timeZone: 'Africa/Douala' });
  await alertOnce(account, 'Netflix refuse la prolongation de ce compte', `Son client serait coupé le ${last}, avant la fin de son bonus. Reprenez la commande dans Qezaly.`);
}

/** Entre deux clients : nouveau mot de passe, tous les appareils déconnectés. */
async function secure(account) {
  if (!account.secureTaskId) {
    const view = await qezaly.secureAccount(account.qezalyId);
    const next = await db.updateFrom(account.id, 'securing', { secureTaskId: view.secure.task_id, nextCheckAt: at(CHECK_MS) });
    if (next && view.secure.state === 'failed') await secureFailed(next);
    return;
  }
  const view = await qezaly.getAccount(account.qezalyId);
  const task = view.secure?.task_id === account.secureTaskId ? view.secure : null;
  if (task?.state === 'done') return release(account, view);
  if (task?.state === 'in_progress') return db.updateFrom(account.id, 'securing', { nextCheckAt: at(CHECK_MS) });
  return secureFailed(account);
}

async function secureFailed(account) {
  const attempts = account.attempts + 1;
  if (attempts < MAX_ATTEMPTS) return db.updateFrom(account.id, 'securing', { attempts, secureTaskId: null, nextCheckAt: at(RETRY_MS) });
  const blocked = await db.updateFrom(account.id, 'securing', { status: 'blocked', attempts });
  if (!blocked) return;
  await alert(
    account,
    'mot de passe et appareils non remis à zéro après 3 essais',
    `L’ancien client peut encore entrer jusqu’à la fin de l’abonnement (${account.paidUntil ? new Date(account.paidUntil).toLocaleDateString('fr-FR') : 'date inconnue'}). Ce compte ne sera plus donné à personne.`
  );
}

/**
 * Qezaly ne répond pas ou refuse : on réessaie. L'administrateur est prévenu au troisième échec
 * si un client attend ou doit être prolongé, au bout d'un jour pour une remise à zéro (`attempts`
 * y compte les essais de l'agent de Qezaly, pas les pannes).
 */
async function failed(account, error) {
  if (error.code !== 'account_busy') console.error(`❌ [NETFLIX] compte ${account.id} (${account.status}) : ${error.code || ''} ${error.message}`);
  const securing = account.status === 'securing';
  const attempts = account.attempts + (securing ? 0 : 1);
  const saved = await db.updateFrom(account.id, account.status, { attempts, nextCheckAt: at(CHECK_MS) });
  const late = securing ? Date.now() - new Date(account.endsAt).getTime() > 24 * HOUR_MS : attempts >= MAX_ATTEMPTS;
  if (saved && late) await alertOnce(saved, UNREACHABLE[account.status], `Erreur : ${error.message}`);
}

async function step(id) {
  let account = await db.getById(id);
  if (account?.status === 'in_use' && new Date(account.endsAt) <= new Date()) {
    account = await db.updateFrom(id, 'in_use', { status: 'securing', secureTaskId: null, orderReference: null, orderRequestedAt: null, attempts: 0, alertedAt: null, nextCheckAt: new Date().toISOString() });
    if (account) await notifyBonusUser(account.userId, ENDED);
  }
  const next = { preparing: prepare, in_use: use, securing: secure }[account?.status];
  if (!next) return;
  try {
    await next(account);
  } catch (e) {
    // État relu : l'étape a pu écrire avant d'échouer.
    await failed((await db.getById(id)) || account, e);
  }
}

// Webhook, réclamation et tâche régulière peuvent viser le même compte : une étape à la fois.
const queues = new Map();
exports.advanceAccount = id => {
  const run = (queues.get(id) || Promise.resolve()).then(() => step(id));
  const settled = run.catch(() => {});
  queues.set(id, settled);
  settled.then(() => queues.get(id) === settled && queues.delete(id));
  return run;
};

/** Comptes dont le bonus est fini, l'abonnement à prolonger, ou l'étape à relire. */
exports.advanceDueAccounts = async () => {
  for (const account of await db.listDue(new Date().toISOString())) {
    await exports.advanceAccount(account.id).catch(e => console.error(`❌ [NETFLIX] compte ${account.id} : ${e.message}`));
  }
};
