// ============================================================================
// callSweep — termine les appels morts (téléphones éteints, app tuée, message perdu)
// ============================================================================
// Les téléphones terminent eux-mêmes leurs appels ; ce passage est le filet, pour qu'un
// appel oublié ne bloque jamais le suivant. Il ne tourne QUE lorsqu'un appel est en
// cours : aucune requête en base le reste du temps.
// ============================================================================
const repos = require('../../repositories');
const { deadReason } = require('./callRules');
const { getCallSettings } = require('./callSettings.service');
const { finishCall } = require('./callLifecycle.service');

const SWEEP_MS = 15 * 1000;
let timer = null;

/** @returns {Promise<number>} appels encore en cours après le passage */
const sweep = async () => {
  const settings = await getCallSettings();
  const active = await repos.calls.getActive();
  let alive = 0;
  for (const call of active) {
    const reason = deadReason(call, settings);
    if (reason) await finishCall(call, { reason, by: 'system' });
    else alive += 1;
  }
  return alive;
};

const run = async () => {
  timer = null;
  let alive = 1;
  try {
    alive = await sweep();
  } catch (err) {
    console.warn(`[call] nettoyage des appels : ${err.message}`);
  }
  if (alive > 0) watchActiveCalls();
};

/** À appeler à chaque nouvel appel : relance le passage tant qu'il en reste un en cours. */
const watchActiveCalls = () => {
  if (timer) return;
  timer = setTimeout(run, SWEEP_MS);
  timer.unref?.();
};

/** Au démarrage du serveur : reprend les appels en cours pendant le redémarrage. */
const resumeCallSweep = () =>
  sweep()
    .then(alive => alive > 0 && watchActiveCalls())
    .catch(err => console.warn(`[call] reprise des appels : ${err.message}`));

module.exports = { watchActiveCalls, resumeCallSweep };
