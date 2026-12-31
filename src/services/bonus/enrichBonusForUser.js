// ============================================================================
// enrichBonusForUser — Construit le payload complet d'un bonus pour UN user
// ============================================================================
// Fusionne 4 sources :
//   1. la définition du bonus (stockée telle quelle en base)
//   2. la progression `bonusStats` (calculée depuis les commandes)
//   3. les compteurs (fastFoodBonusCount, totalClaimedCount, userClaimedCount)
//   4. l'état de la demande de CE user (requestStatus, claimedAt, usageCount, redeemed)
// ============================================================================

const { statsForBonus, CLAIMED_STATUSES } = require('./bonusStats.util');
const { evaluateDownload, resolveCampaign, canUploadProof } = require('./statusViewSchedule.util');

// Statuts d'une entrée de demande considérés comme "réclamé/accordé".
const CLAIMED_ENTRY_STATUSES = CLAIMED_STATUSES;

/**
 * Réclamation COURANTE parmi plusieurs lignes d'un même (user, bonus).
 *
 * Depuis la migration 029, chaque réclamation est une ligne distincte : les
 * cycles précédents restent en base comme historique. La courante est marquée
 * `isCurrent` — un index unique partiel garantit qu'il n'y en a jamais deux,
 * donc pas de tri ni d'arbitrage à faire ici.
 *
 * @param {Array} requests réclamations d'un même bonus
 * @returns {Object|null}
 */
function pickCurrentRequest(requests) {
  return (requests || []).find(r => r && r.isCurrent) || null;
}

/**
 * Indexe les réclamations d'un user par bonusId, en ne gardant que la COURANTE.
 * @param {Array} userRequests toutes les lignes du user (tous bonus confondus)
 * @returns {Object} map bonusId -> réclamation courante
 */
function indexCurrentRequestsByBonus(userRequests) {
  const byBonus = {};
  for (const req of userRequests || []) {
    if (req && req.bonusId && req.isCurrent) byBonus[req.bonusId] = req;
  }
  return byBonus;
}

/**
 * Dérive l'état de demande d'un user à partir de son bonus_request.
 * `status` est un tableau d'entrées {status, totalBonus, createdAt}.
 */
function deriveRequestState(request) {
  const base = {
    requestStatus: 'none',
    claimedAt: null,
    startsAt: null,
    endsAt: null,
    usageCount: 0,
    redeemed: false,
    userClaimedCount: 0,
    code: null,
    armed: false,
    rewardCredentials: null,
  };
  if (!request) return base;

  const entries = Array.isArray(request.status) ? request.status : [];
  const claimedEntries = entries.filter(e => e && CLAIMED_ENTRY_STATUSES.includes(e.status));
  const hasPending = entries.some(e => e && e.status === 'pending');

  base.userClaimedCount = claimedEntries.length;

  if (hasPending) base.requestStatus = 'pending';
  else if (claimedEntries.length > 0) base.requestStatus = 'approved';

  // Identifiants livrés (Netflix, clé…) portés par la dernière entrée honorée.
  const withCredentials = entries.filter(e => e && e.rewardCredentials);
  if (withCredentials.length > 0) base.rewardCredentials = withCredentials[withCredentials.length - 1].rewardCredentials;

  // Date de réclamation = createdAt de la dernière entrée accordée
  if (claimedEntries.length > 0) {
    const last = claimedEntries.reduce(
      (acc, e) => {
        const t = new Date(e.createdAt || 0).getTime();
        return t > acc.t ? { t, e } : acc;
      },
      { t: -Infinity, e: null }
    ).e;
    base.claimedAt = last ? last.createdAt || null : null;

    // Point de départ de la validité. Pour un bonus à identifiants (Netflix…),
    // l'entrée est créée `pending` au claim et n'est honorée qu'à la livraison :
    // compter depuis `createdAt` ferait perdre au user tous les jours d'attente.
    // `validityStartsAt` est figé à la PREMIÈRE livraison (cf.
    // rewardCredentialsBonus.service) — une correction ultérieure des accès ne
    // doit pas prolonger la fenêtre.
    base.startsAt = last?.validityStartsAt || base.claimedAt;
    // Fin réelle d'un compte Netflix, liée à la date affichée par Netflix (cf. bonus-netflix.md).
    base.endsAt = last?.validityEndsAt || null;
  }

  // usageCount / redeemed / code : portés par extra_data de la demande
  if (typeof request.usageCount === 'number') base.usageCount = request.usageCount;
  if (typeof request.redeemed === 'boolean') base.redeemed = request.redeemed;
  if (typeof request.code === 'string') base.code = request.code;
  if (typeof request.armed === 'boolean') base.armed = request.armed;

  return base;
}

/**
 * Date d'expiration du code = startsAt + claimDuration (jours).
 *
 * `startsAt` vaut la date de réclamation dans le cas général, mais la date de
 * LIVRAISON des identifiants pour un bonus `requiresRewardCredentials` : la
 * validité ne peut pas courir avant que le user ait reçu ses accès.
 * @returns {string|null} ISO ou null si non réclamé / durée non définie
 */
function computeExpiresAt(startsAt, claimDuration) {
  if (!startsAt || !claimDuration) return null;
  const at = new Date(startsAt);
  if (Number.isNaN(at.getTime())) return null;
  at.setUTCDate(at.getUTCDate() + Number(claimDuration));
  return at.toISOString();
}

/** Fin d'une réclamation : celle posée à la livraison si elle existe, sinon départ + durée. */
const expiresAtOf = (state, claimDuration) => state.endsAt || computeExpiresAt(state.startsAt, claimDuration);

/**
 * @param {Object} bonus                définition du bonus (mappée)
 * @param {Object} ctx
 * @param {Array}  ctx.orders           commandes du user
 * @param {Object} ctx.userRequestByBonus  map bonusId -> réclamation COURANTE du user
 * @param {Object} ctx.userRequestsByBonus  map bonusId -> TOUTES ses réclamations
 *                                          (historique : alimente userClaimedCount)
 * @param {Object} ctx.fastFoodBonusCounts map fastFoodId -> nb de bonus du fastfood
 * @param {Object} ctx.totalClaimCounts    map bonusId -> nb total de réclamations (tous users)
 * @param {Object} [ctx.flyerDownload]     ligne `bonus_flyer_downloads` du user pour CE bonus
 *                                          (null si jamais téléchargé) — pilote `canUpload`
 * @param {Date}   [ctx.now]
 */
function enrichBonusForUser(bonus, ctx) {
  const {
    orders = [],
    userRequestByBonus = {},
    userRequestsByBonus = {},
    userRequests = [],
    fastFoodBonusCounts = {},
    totalClaimCounts = {},
    isAdmin = false,
    flyerDownload = null,
    now = new Date(),
  } = ctx || {};

  const fastFoodId = bonus.fastFoodId ?? null;

  // Le retrait du flyer est ouvert le jour de campagne, autant de fois que voulu :
  // seule la date le ferme. Ne dépend donc que du bonus, pas du user.
  // Seuls les bonus à flyer sont concernés — pour les autres, `false` sans objet.
  const canDownload = bonus.flyerUrl ? evaluateDownload(bonus, null, now).canDownload : false;
  // Pendant du précédent, côté claim : le délai post-publication est-il écoulé ?
  // Le front active son bouton d'envoi de la vidéo sans rejouer le calcul.
  // Les deux conditions du claim sont reprises telles quelles (`checkProofDelay`) :
  // un flyer retiré, et pas encore consommé par une réclamation (migration 032).
  // Sans elles, le bouton s'afficherait alors que le claim répondrait 400.
  const canUpload = bonus.flyerUrl ? canUploadProof(bonus, now) && !!flyerDownload && !flyerDownload.proofUploadedAt : false;

  // Calendrier de la campagne : le front affiche « retrait le 5, poste le 6 entre
  // 18h et 21h » sans rejouer la règle du J+1. Les bornes du créneau sont des
  // instants absolus (ISO), déjà résolus dans le fuseau du bonus — le front les
  // rend directement. `null` si le bonus n'a pas de campagne.
  const campaign = resolveCampaign(bonus);
  // UNE SEULE forme selon l'appelant, jamais les deux — sinon le front reçoit
  // deux fois la même information :
  //   - admin : `criteria.schedule` brut (c'est ce qu'il édite et renvoie en PATCH) ;
  //   - user  : `campaignSchedule`, dates déjà résolues, prêtes à afficher.
  const campaignSchedule =
    !isAdmin && campaign
      ? {
          downloadDate: campaign.downloadDate,
          postDate: campaign.postDate,
          postWindowStart: campaign.postWindowStart.toISOString(),
          postWindowEnd: campaign.postWindowEnd.toISOString(),
        }
      : null;

  // Le user n'a que faire de la config brute (règle du J+1, fuseau…) : elle est
  // déjà résolue dans `campaignSchedule`. On ne la sert qu'à l'admin.
  let criteria = bonus.criteria ?? null;
  if (!isAdmin && criteria && typeof criteria === 'object' && 'schedule' in criteria) {
    const { schedule, ...rest } = criteria;
    criteria = rest;
  }

  const request = userRequestByBonus[bonus.id];
  const requestState = deriveRequestState(request);

  // Historique : une réclamation = une LIGNE (migration 029), courante ou non.
  // Le nombre de fois que CE user a réclamé CE bonus se compte donc sur toutes
  // ses lignes, pas sur les seules entrées `status` de la courante.
  const allForBonus = userRequestsByBonus[bonus.id] || (request ? [request] : []);
  const userClaimedCount = allForBonus.reduce((n, r) => n + deriveRequestState(r).userClaimedCount, 0);

  // Solde affiché = brut (commandes) − paliers consommés sur la fenêtre.
  // Pot commun : on déduit les réclamations de TOUS les bonus du user.
  const bonusStats = statsForBonus(bonus, orders, userRequests, now);

  const expiresAt = expiresAtOf(requestState, bonus.claimDuration);
  const expired = expiresAt ? new Date(expiresAt) < now : false;

  // Cycle terminé (code épuisé ou périmé) : la réclamation n'est plus active.
  // On repasse en `none` pour que le front propose de réclamer à nouveau dès que
  // le palier est de nouveau atteint. L'historique (`userClaimedCount`) est
  // conservé, et le code périmé n'est plus exposé.
  const cycleClosed = requestState.requestStatus === 'approved' && (requestState.redeemed || expired);

  const requestStatus = cycleClosed ? 'none' : requestState.requestStatus;
  const code = cycleClosed ? null : requestState.code;
  const claimedAt = cycleClosed ? null : requestState.claimedAt;
  const startsAt = cycleClosed ? null : requestState.startsAt;

  return {
    // ── Définition (base) ──
    id: bonus.id,
    type: bonus.type ?? null,
    name: bonus.name ?? null,
    description: bonus.description ?? null,
    criteria,
    fastFoodId,
    fastFoodName: bonus.fastFoodName ?? null,
    active: bonus.active ?? true,
    claimDuration: bonus.claimDuration ?? null,
    // ⚠️ `flyerUrl` et `claimDelayHours` ne sont PAS exposés ici : le flyer ne
    // s'obtient que par GET /bonus/:id/flyer, qui seul horodate le retrait. Les
    // servir au GET permettrait de récupérer le visuel sans déclencher le délai.
    // Le front n'a besoin que de savoir si le retrait est encore ouvert, et
    // QUAND poster / réclamer :
    canDownload,
    canUpload,
    campaignSchedule,
    requiresRewardCredentials: bonus.requiresRewardCredentials ?? false,
    requiresProfile: bonus.requiresProfile ?? false,
    usageLimit: bonus.usageLimit ?? null,
    createdAt: bonus.createdAt ?? null,

    // ── Progression du user (calculée) ──
    bonusStats,

    // ── Compteurs ──
    fastFoodBonusCount: fastFoodId ? fastFoodBonusCounts[fastFoodId] || 0 : 0,
    totalClaimedCount: totalClaimCounts[bonus.id] || 0,
    userClaimedCount,

    // ── État de la demande de CE user ──
    // `requestId` : identifie la réclamation COURANTE. Indispensable au front
    // pour cibler une ligne précise (livraison des credentials, historique) —
    // depuis la migration 029 il en existe une par cycle.
    requestId: cycleClosed ? null : (request?.id ?? null),
    // Un cycle terminé (épuisé/expiré) est remis à zéro : le user peut
    // re-réclamer dès que le palier est de nouveau atteint.
    requestStatus,
    claimedAt,
    // Départ de la fenêtre de validité : `claimedAt` en général, date de
    // livraison des identifiants pour un bonus `requiresRewardCredentials`.
    // C'est `startsAt` (et non `claimedAt`) qui porte `expiresAt`.
    startsAt,
    usageCount: cycleClosed ? 0 : requestState.usageCount,
    redeemed: cycleClosed ? false : requestState.redeemed,
    // Armement global (page bonus) : le bonus s'appliquera à la prochaine
    // commande éligible. Un cycle terminé n'est plus armable.
    armed: cycleClosed ? false : requestState.armed,

    // ── Code de réclamation & validité ──
    code,
    // Identifiants livrés pour les bonus `requiresRewardCredentials` (null tant que
    // la réclamation est `pending`, ou une fois le cycle terminé).
    rewardCredentials: cycleClosed ? null : requestState.rewardCredentials,
    expiresAt: cycleClosed ? null : expiresAt,
    expired: cycleClosed ? false : expired,
    remainingUses: bonus.usageLimit != null ? (cycleClosed ? Number(bonus.usageLimit) : Math.max(0, Number(bonus.usageLimit) - requestState.usageCount)) : null,
  };
}

module.exports = { enrichBonusForUser, deriveRequestState, computeExpiresAt, expiresAtOf, pickCurrentRequest, indexCurrentRequestsByBonus, CLAIMED_ENTRY_STATUSES };
