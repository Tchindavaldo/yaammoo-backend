// ============================================================================
// claimBonusService — Réclamation d'un bonus (nouveau modèle fidélité)
// ============================================================================
// Flux (auto-approuvé + vérification d'éligibilité côté backend) :
//   1. Charge la définition du bonus (404 si absent) ; refuse si inactif.
//   2. Vérifie que le palier est atteint (`firstOrder` : une commande livrée, une seule fois).
//   3. Empêche une double réclamation active (déjà pending/approved non consommé).
//   4. Ajoute une entrée `approved` dans le bonus_request du user → `claimedAt`.
//   5. Notifie le user (best-effort).
// ============================================================================
const repos = require('../../repositories');
const { isBonusEligible, isFirstOrderBonus, hasClaimedBonus, measureConsumption, collectSpentOrderIds } = require('./bonusStats.util');
const { emitBonusStats } = require('./emitBonusStats');
const { deriveRequestState, expiresAtOf, pickCurrentRequest } = require('./enrichBonusForUser');
const { generateUniqueBonusCode } = require('./bonusCode.util');
const { notifyBonusUser } = require('./notifyBonusUser');
const { isAutomaticNetflix, startNetflixBonus } = require('../netflix/assignAccount.service');
const { netflixQuota, alertIfLast } = require('../netflix/monthlyCap.service');
const { uploadFileToSupabase } = require('../storage/uploadFile.service');
const { targetlessCriteriaKinds } = require('../../interface/bonusFields');
const { computeClaimableAt } = require('./statusViewSchedule.util');
const { getIO } = require('../../socket');

/**
 * Garde des bonus à preuve (`status_view`) : le user doit avoir téléchargé le
 * flyer, l'avoir posté, et laissé s'écouler `claimDelayHours` heures — sinon la
 * preuve ne vaut rien (un statut publié 2 minutes n'a été vu de personne).
 * @returns {Promise<{blocked:boolean, message?:string}>}
 */
async function checkProofDelay(userId, bonus) {
  const download = await repos.bonusFlyerDownloads.getByUserAndBonus(userId, bonus.id);
  if (!download) {
    return { blocked: true, message: "Vous devez d'abord télécharger le flyer à poster." };
  }

  // Téléchargement déjà consommé par une réclamation (migration 032) : la ligne
  // survit désormais au claim, c'est ce marqueur — et non sa disparition — qui
  // interdit de réclamer deux fois sur le même retrait.
  if (download.proofUploadedAt) {
    return { blocked: true, message: 'Vous avez déjà envoyé votre preuve. Téléchargez à nouveau le flyer pour un nouveau cycle.' };
  }

  const delayHours = Number(bonus.claimDelayHours) || 0;

  // Bonus à campagne : le délai court depuis la FIN du créneau de publication du
  // lendemain, pas depuis le téléchargement. C'est l'heure de post qui dicte —
  // télécharger le flyer à 8h ou à 22h ne change rien à la date de claim.
  const campaignClaimableAt = computeClaimableAt(bonus);
  if (campaignClaimableAt) {
    if (new Date() < campaignClaimableAt) {
      const remaining = Math.ceil((campaignClaimableAt - new Date()) / 3600000);
      return {
        blocked: true,
        message: `Le flyer doit rester posté ${delayHours}h après le créneau de publication. Réclamation possible dans ${remaining}h.`,
        claimableAt: campaignClaimableAt.toISOString(),
      };
    }
    return { blocked: false };
  }

  // Bonus sans campagne (existant) : délai depuis le téléchargement.
  if (delayHours <= 0) return { blocked: false };

  const claimableAt = new Date(new Date(download.downloadedAt).getTime() + delayHours * 3600 * 1000);
  if (new Date() < claimableAt) {
    const remaining = Math.ceil((claimableAt - new Date()) / 3600000);
    return {
      blocked: true,
      message: `Le flyer doit rester posté ${delayHours}h. Réclamation possible dans ${remaining}h.`,
      claimableAt: claimableAt.toISOString(),
    };
  }
  return { blocked: false };
}

/**
 * @param {string} userId   uid du user courant (token Firebase)
 * @param {string} bonusId  id du bonus à réclamer
 * @param {Object} [opts]
 * @param {Object} [opts.proofVideo] fichier multer : vidéo attestant que le flyer
 *                                   a été posté (bonus `status_view` uniquement)
 * @returns {Promise<{success:boolean, status?:number, message:string, data?:object}>}
 */
exports.claimBonusService = async (userId, bonusId, { proofVideo = null } = {}) => {
  try {
    if (!userId) return { success: false, status: 401, message: 'Utilisateur non authentifié.' };
    if (!bonusId) return { success: false, status: 400, message: 'bonusId requis.' };

    const bonus = await repos.bonus.getById(bonusId);
    if (!bonus) return { success: false, status: 404, message: 'Bonus non trouvé.' };
    if (bonus.active === false) return { success: false, status: 400, message: "Ce bonus n'est pas actif." };

    // Toutes les réclamations du user : le décrément est un POT COMMUN partagé
    // entre tous les bonus (plateforme et fastfood confondus).
    const userRequests = await repos.bonusRequests.getByUser(userId);
    // Réclamation COURANTE de ce bonus (`isCurrent`). Les autres lignes sont
    // l'historique des cycles précédents : elles ne comptent que pour le pot
    // commun et `userClaimedCount`.
    const existing = pickCurrentRequest(userRequests.filter(r => r.bonusId === bonusId));

    // Anti-doublon : une réclamation reste active tant qu'elle n'est ni
    // entièrement consommée ni expirée.
    const state = deriveRequestState(existing);
    const currentExpiresAt = expiresAtOf(state, bonus.claimDuration);
    const stillValid = !currentExpiresAt || new Date(currentExpiresAt) >= new Date();
    if (state.requestStatus === 'pending' || (state.requestStatus === 'approved' && !state.redeemed && stillValid)) {
      return { success: false, status: 409, message: 'Vous avez déjà une réclamation active pour ce bonus.' };
    }

    const firstOrder = isFirstOrderBonus(bonus);
    if (firstOrder && hasClaimedBonus(bonus, userRequests)) {
      return { success: false, status: 409, message: 'Vous avez déjà profité de ce bonus. Il est offert une seule fois.' };
    }

    // Bonus à preuve (`status_view`) : pas de palier de commandes, mais une vidéo
    // obligatoire + le délai d'affichage du statut. On contrôle AVANT d'uploader
    // quoi que ce soit, pour ne pas stocker un fichier d'un claim qui sera refusé.
    const needsProof = targetlessCriteriaKinds.includes(bonus.criteria?.kind);
    let proofVideoUrl = null;
    if (needsProof) {
      const delay = await checkProofDelay(userId, bonus);
      if (delay.blocked) {
        return { success: false, status: 400, message: delay.message, data: delay.claimableAt ? { claimableAt: delay.claimableAt } : undefined };
      }
      if (!proofVideo) {
        return { success: false, status: 400, message: 'La vidéo attestant la publication du statut est requise.' };
      }
      proofVideoUrl = await uploadFileToSupabase(proofVideo, 'bonusProofs');
    }

    // Éligibilité sur le solde DÉCRÉMENTÉ (source de vérité backend) : un palier
    // déjà consommé ne peut être re-réclamé sans nouvelles commandes.
    const orders = await repos.orders.getByUser(userId);
    const { eligible, metric, target } = isBonusEligible(bonus, orders, userRequests);
    if (!eligible) {
      return {
        success: false,
        status: 400,
        message: firstOrder ? 'Ce bonus se débloque quand votre première commande est livrée.' : `Palier non atteint (${metric}/${target}).`,
      };
    }

    // Chaque bonus Netflix peut débiter notre carte : plafond du mois, avant d'écrire quoi que ce soit.
    const quota = isAutomaticNetflix(bonus) ? await netflixQuota() : null;
    if (quota?.full) return { success: false, status: 409, message: quota.message };

    // Bonus à livraison manuelle (identifiants Netflix, clé…) : la réclamation
    // reste `pending` jusqu'à ce qu'un admin/marchand fournisse les identifiants.
    // Les autres sont auto-approuvés et le code est délivré immédiatement.
    const needsRewardCredentials = bonus.requiresRewardCredentials === true;

    const now = new Date().toISOString();
    // Modèle SOLDÉ : on exclut les commandes déjà dépensées par une réclamation
    // antérieure (pot commun), puis on mémorise celles que CE claim consomme —
    // par leurs IDs, plus les totaux dans LES DEUX unités (un palier en FCFA ne
    // peut pas être soustrait d'un compteur de commandes, et inversement).
    //
    // ⚠️ Le décrément a lieu DÈS le claim, y compris en `pending` : sans ça, le
    // user pourrait réclamer plusieurs bonus avec le même solde pendant que la
    // livraison est en cours de traitement.
    const spentOrderIds = collectSpentOrderIds(userRequests);
    const { consumedCount, consumedAmount, consumedOrderIds } = measureConsumption(bonus, orders, { spentOrderIds });

    const entry = {
      status: needsRewardCredentials ? 'pending' : 'approved',
      target: target,
      kind: bonus.criteria?.kind ?? null,
      period: bonus.criteria?.period ?? null,
      consumedCount,
      consumedAmount,
      consumedOrderIds,
      // Preuve du bonus `status_view` : l'admin la visionne avant de livrer les
      // identifiants. Elle reste attachée à SON cycle de réclamation.
      ...(proofVideoUrl ? { proofVideoUrl } : {}),
      createdAt: now,
    };
    // Chaque réclamation ouvre sa PROPRE ligne : son tableau `status` ne porte
    // que sa propre entrée. L'historique se lit en listant les lignes du user,
    // plus en dépliant un JSONB accumulé.
    const statusArray = [entry];

    // Chaque réclamation ouvre un nouveau cycle d'utilisation : code neuf,
    // compteur d'usage remis à zéro. En attente de livraison, aucun code n'est
    // délivré — il le sera par le rewardCredentials.
    const code = needsRewardCredentials ? null : await generateUniqueBonusCode(c => repos.bonusRequests.codeExists(c));
    // Un nouveau cycle repart désarmé : le user ré-arme explicitement s'il veut
    // que le bonus s'applique à sa prochaine commande.
    const usageFields = { code, usageCount: 0, redeemed: false, armed: false };

    // TOUJOURS une nouvelle ligne : `createCurrent` démote le cycle précédent
    // (il devient de l'historique consultable) avant d'insérer celle-ci.
    // `firstOrder` : id fixe par client. Deux appuis simultanés donnent le même id,
    // la clé primaire refuse le second.
    const saved = await repos.bonusRequests.createCurrent({
      ...(firstOrder ? { id: `${bonusId}_${userId}` } : {}),
      userId,
      bonusId,
      status: statusArray,
      ...usageFields,
    });

    // Le téléchargement a été « consommé » par ce claim : on le MARQUE au lieu de
    // le supprimer (migration 032). La trace du retrait et de la preuve envoyée
    // survit, et le prochain cycle se rouvre au prochain téléchargement.
    if (needsProof) {
      try {
        await repos.bonusFlyerDownloads.markProofUploaded(userId, bonusId, proofVideoUrl);
      } catch (err) {
        console.error('claimBonus: marquage du téléchargement échoué (non bloquant):', err.message);
      }
    }

    const finalState = deriveRequestState(saved);
    const expiresAt = expiresAtOf(finalState, bonus.claimDuration);

    // POT COMMUN GLOBAL : le décrément touche le solde de TOUS les bonus, pas
    // seulement celui réclamé. On recalcule donc l'ensemble et on le pousse par
    // socket — le front applique la map sans avoir à re-GET.
    const updatedRequests = [...userRequests, saved];
    const bonusStats = await emitBonusStats(userId, { orders, userRequests: updatedRequests });

    // État de CETTE réclamation. Le reste (nom, usageLimit…) est déjà connu via
    // GET /bonus/all et n'a pas bougé.
    const claimState = {
      bonusId,
      requestId: saved.id,
      requestStatus: finalState.requestStatus,
      code: finalState.code,
      claimedAt: finalState.claimedAt,
      startsAt: finalState.startsAt,
      expiresAt,
      proofVideoUrl,
    };

    // Room nommée par l'uid, sans préfixe (cf. CLAUDE.md / socket.js).
    // Pas de `bonusStats` ici : les soldes sont portés par `bonus.stats_updated`,
    // émis juste au-dessus — un seul événement fait autorité sur le solde.
    try {
      getIO().to(userId).emit('bonus.claimed', { data: claimState });
    } catch (err) {
      console.error('claimBonus: émission socket échouée (non bloquant):', err.message);
    }
    // Le message diffère selon l'issue : un bonus à livraison manuelle n'est pas
    // encore utilisable, promettre le contraire serait trompeur.
    await notifyBonusUser(userId, {
      title: 'Bonus',
      body: needsRewardCredentials ? 'Votre réclamation est en cours de traitement.' : 'Votre bonus a été réclamé avec succès.',
    });
    // Compte Netflix ouvert par Qezaly : en arrière-plan, les accès arrivent par socket + push.
    if (quota) {
      startNetflixBonus(saved, bonus);
      alertIfLast(quota);
    }

    return {
      success: true,
      status: 201,
      message: needsRewardCredentials ? 'Réclamation enregistrée, en attente de livraison.' : 'Bonus réclamé avec succès.',
      // La réponse HTTP porte les soldes : un claim reste correct même si le
      // socket est déconnecté, sans re-GET.
      data: { ...claimState, bonusStats },
    };
  } catch (error) {
    if (error?.code === '23505') return { success: false, status: 409, message: 'Vous avez déjà une réclamation active pour ce bonus.' };
    console.error('Erreur dans claimBonusService:', error);
    return { success: false, status: 500, message: error.message || 'Erreur serveur lors de la réclamation.' };
  }
};
