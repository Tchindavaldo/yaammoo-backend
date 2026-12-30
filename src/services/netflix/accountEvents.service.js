// Événements de Qezaly sur un compte Netflix de Yaammoo : code ou lien de connexion, rappel de
// fin, changement d'état. Le client qui a le compte EN CE MOMENT est prévenu par push ; personne
// ne l'est quand le compte n'est chez aucun client. Utilisé par controllers/netflix/webhook.
const repos = require('../../repositories');
const { notifyBonusUser } = require('../bonus/notifyBonusUser');
const { advanceAccount } = require('./accountLifecycle.service');

/** Le rappel de Qezaly porte sur l'abonnement : il ne concerne le client que si son bonus finit avec lui. */
const SAME_END_MS = 3 * 24 * 3600e3;

const day = iso => new Date(iso).toLocaleDateString('fr-FR', { timeZone: 'Africa/Douala', day: 'numeric', month: 'long' });

const codeMessage = e => ({
  title: e.code ? 'Votre code Netflix' : 'Netflix vous demande une confirmation',
  body: [e.code && `Votre code : ${e.code}`, e.link && `Ouvrez ce lien pour continuer : ${e.link}`].filter(Boolean).join('\n'),
});

/** Étape 3 (terminé) absente : accountLifecycle prévient lui-même à la fin du bonus, quelle que soit sa durée. */
const REMINDERS = {
  1: a => ({ title: 'Votre bonus Netflix se termine bientôt', body: `Vous pouvez regarder Netflix jusqu’au ${day(a.endsAt)}.` }),
  2: a => ({ title: 'Derniers moments de votre bonus Netflix', body: `Votre accès à Netflix s’arrête le ${day(a.endsAt)}.` }),
};

function messageFor(event, account) {
  if (event.event === 'account.code') return event.code || event.link ? codeMessage(event) : null;
  if (!event.paid_until || Math.abs(new Date(event.paid_until) - new Date(account.endsAt)) > SAME_END_MS) return null;
  return REMINDERS[event.stage]?.(account) || null;
}

/** @returns {Promise<{ handled: boolean }>} */
exports.handleQezalyEvent = async event => {
  const account = await repos.netflixAccounts.getByQezalyId(event.account_id);
  if (!account) {
    console.warn(`⚠️ [NETFLIX] ${event.event} : compte ${event.account_id} inconnu`);
    return { handled: false };
  }
  if (event.event === 'account.changed') {
    // Relit l'état chez Qezaly : en arrière-plan, sa réponse n'attend pas. En cas d'échec, netflixAccountsJob reprend.
    advanceAccount(account.id).catch(e => console.error(`❌ [NETFLIX] compte ${account.id} : ${e.message}`));
    return { handled: true };
  }
  const current = account.status === 'in_use' && new Date(account.endsAt) > new Date();
  const message = current ? messageFor(event, account) : null;
  if (!message) return { handled: false };
  if (!(await notifyBonusUser(account.userId, message))) throw new Error('notification non envoyée');
  return { handled: true };
};
