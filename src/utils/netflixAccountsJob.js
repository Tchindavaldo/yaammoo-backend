// netflixAccountsJob : toutes les 10 min, fait avancer les comptes Netflix des bonus — bonus
// terminé (remise à zéro), réessais, événement de Qezaly perdu. Sans effet si Qezaly n'est pas
// configuré. Voir services/netflix/accountLifecycle.service.js.
const { isConfigured } = require('../config/qezaly');
const { advanceDueAccounts } = require('../services/netflix/accountLifecycle.service');

const EVERY_MS = 10 * 60000;
let started = false;
let running = false;

async function runOnce() {
  if (running || !isConfigured()) return;
  running = true;
  try {
    await advanceDueAccounts();
  } catch (e) {
    console.error('[netflixAccountsJob] échec :', e.message);
  } finally {
    running = false;
  }
}

exports.startNetflixAccountsJob = () => {
  if (started) return;
  started = true;
  setTimeout(runOnce, 60000);
  setInterval(runOnce, EVERY_MS);
};
