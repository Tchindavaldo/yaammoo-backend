// ============================================================================
// rewardCredentialsBonusService — Livraison manuelle d'une réclamation en attente
// ============================================================================
// Les bonus marqués `requiresRewardCredentials` (Netflix, clé de jeu…) ne sont pas
// auto-approuvés : le claim reste `pending` jusqu'à ce qu'un admin (bonus
// plateforme) ou le marchand propriétaire fournisse les identifiants.
// Bonus Netflix de la plateforme : livré tout seul (architecture/bonus-netflix.md),
// cette livraison à la main reste possible.
//
// Flux :
//   1. Charge la réclamation + le bonus (404 si absents).
//   2. Autorisation : admin, ou propriétaire de la boutique du bonus.
//   3. Livre (deliverCredentials.service.js) : entrée `approved`, code, socket + push ;
//      refuse si aucune entrée à livrer ou à corriger.
// ============================================================================
const repos = require('../../repositories');
const { deliverCredentials } = require('./deliverCredentials.service');

/**
 * Pour un bonus à profil (`requiresProfile`, cf. migration 017),
 * `rewardCredentials.profile` doit porter le nom du profil attribué au user ET son
 * code d'accès — sans quoi les identifiants de compte seuls ne permettent pas
 * d'entrer sur le profil.
 *
 * L'exigence est portée par le bonus lui-même : aucune liste de types en dur ici,
 * la règle se change en base ou via PATCH /bonus/:id.
 * @returns {string|null} message d'erreur, ou null si valide
 */
function validateProfileCredentials(bonus, rewardCredentials) {
  if (!bonus?.requiresProfile) return null;

  const label = bonus.name || bonus.type || 'ce bonus';
  const profile = rewardCredentials.profile;
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
    return `« ${label} » donne accès à un profil : rewardCredentials.profile est requis (objet {name, code}).`;
  }

  const missing = ['name', 'code'].filter(k => {
    const v = profile[k];
    return typeof v !== 'string' || v.trim() === '';
  });
  if (missing.length > 0) {
    return `« ${label} » donne accès à un profil : rewardCredentials.profile.${missing.join(' et .')} ${missing.length > 1 ? 'sont requis' : 'est requis'} (chaîne non vide).`;
  }

  return null;
}

/**
 * @param {string} requestId    id du bonus_request à livrer
 * @param {Object} rewardCredentials  identifiants livrés (forme libre : login/password,
 *                              clé, lien… selon le type de bonus). Si le bonus est
 *                              `requiresProfile` : `profile {name, code}` est
 *                              obligatoire en plus des identifiants de compte.
 * @param {string} viewerUid    uid de l'appelant (req.user.uid)
 */
exports.rewardCredentialsBonusService = async (requestId, rewardCredentials, viewerUid) => {
  try {
    if (!viewerUid) return { success: false, status: 401, message: 'Utilisateur non authentifié.' };
    if (!requestId) return { success: false, status: 400, message: 'requestId requis.' };
    if (!rewardCredentials || typeof rewardCredentials !== 'object' || Array.isArray(rewardCredentials) || Object.keys(rewardCredentials).length === 0) {
      return { success: false, status: 400, message: 'rewardCredentials requis (objet non vide).' };
    }

    const request = await repos.bonusRequests.getById(requestId);
    if (!request) return { success: false, status: 404, message: 'Réclamation non trouvée.' };

    const bonus = await repos.bonus.getById(request.bonusId);
    if (!bonus) return { success: false, status: 404, message: 'Bonus non trouvé.' };

    // Les bonus à profil (Netflix…) sont inutilisables sans le profil ET son code
    // d'accès : on refuse la livraison plutôt que de livrer des accès incomplets.
    const profileError = validateProfileCredentials(bonus, rewardCredentials);
    if (profileError) return { success: false, status: 400, message: profileError };

    // Autorisation : chacun gère sa part — admin pour les bonus plateforme,
    // marchand propriétaire pour les bonus de sa boutique.
    const viewer = await repos.users.getUserByIdSafe(viewerUid);
    if (!viewer) return { success: false, status: 404, message: 'Utilisateur non trouvé.' };
    const isAdmin = !!viewer.isAdmin;

    if (bonus.fastFoodId) {
      const fastFood = await repos.fastfoods.getById(bonus.fastFoodId);
      if (!isAdmin && viewerUid !== fastFood?.userId) {
        return { success: false, status: 403, message: "Vous n'êtes pas propriétaire de cette boutique." };
      }
    } else if (!isAdmin) {
      return { success: false, status: 403, message: 'Seul un administrateur peut livrer un bonus plateforme.' };
    }

    const delivered = await deliverCredentials(request, bonus, rewardCredentials, viewerUid);
    if (!delivered) return { success: false, status: 409, message: 'Aucune réclamation à livrer ou à corriger.' };

    return {
      success: true,
      status: 200,
      message: delivered.isCorrection ? 'Identifiants mis à jour avec succès.' : 'Bonus livré avec succès.',
      data: delivered.payload,
    };
  } catch (error) {
    console.error('Erreur dans rewardCredentialsBonusService:', error);
    return { success: false, status: 500, message: error.message || 'Erreur serveur lors de la livraison.' };
  }
};
