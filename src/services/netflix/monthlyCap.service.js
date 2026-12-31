// Plafond mensuel des bonus Netflix livrés tout seuls (Qezaly débite notre carte).
// Compte les réclamations du mois, au calendrier du Cameroun. Utilisé par claimBonus.service.
// Doc : architecture/bonus-netflix.md (« Plafond mensuel »).
const repos = require('../../repositories');
const { getSettings, KEYS } = require('../settings/settings.service');
const { FALLBACKS } = require('../settings/settings.keys');
const { alertAdmins } = require('../whatsapp/admin/adminAlerts.service');
const { isAutomaticNetflix } = require('./assignAccount.service');

const DOUALA_MS = 3600e3; // UTC+1, sans heure d'été

/** Premier jour du mois (décalé de `offset` mois) à minuit, heure du Cameroun. */
const monthStart = (offset = 0) => {
  const local = new Date(Date.now() + DOUALA_MS);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + offset, 1) - DOUALA_MS);
};

/**
 * Lève si la base ne répond pas : jamais de débit sans avoir compté.
 * @returns {Promise<{ cap: number, used: number, full: boolean, message: string }>}
 */
exports.netflixQuota = async () => {
  const value = Number((await getSettings())[KEYS.NETFLIX_BONUS_MONTHLY_CAP]);
  const cap = Number.isInteger(value) && value >= 0 ? value : FALLBACKS[KEYS.NETFLIX_BONUS_MONTHLY_CAP];
  const ids = (await repos.bonus.getAll()).filter(isAutomaticNetflix).map(b => b.id);
  const used = await repos.bonusRequests.countSince(ids, monthStart().toISOString());
  const next = monthStart(1).toLocaleDateString('fr-FR', { timeZone: 'Africa/Douala', day: 'numeric', month: 'long' }).replace(/^1 /, '1er ');
  return { cap, used, full: used >= cap, message: `Tous les bonus Netflix de ce mois ont été offerts. Le vôtre est gardé : réclamez-le à partir du ${next}.` };
};

/** Dernière place du mois prise : l'administrateur est prévenu une fois. Ne lève jamais. */
exports.alertIfLast = async ({ cap, used }) => {
  if (used + 1 !== cap) return;
  await alertAdmins({
    source: 'netflix',
    who: 'Bonus Netflix',
    summary: `plafond du mois atteint (${cap})`,
    details: 'Les prochains clients devront attendre le mois prochain. Pour en offrir plus, changez le réglage netflix_bonus_monthly_cap.',
  }).catch(e => console.error(`❌ [NETFLIX] alerte de plafond : ${e.message}`));
};
