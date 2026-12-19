// ============================================================================
// setSupportThreadStatusService — change le statut d'un fil (reservé a l'admin)
// ============================================================================
// `open` = l'agent IA du support reprend la main (et repond au dernier message resté sans
// reponse) ; `pending` = fil en suspens, suivi par l'equipe ; `closed` = clos.
// Doc : architecture/support.md.
const repos = require('../../repositories');
const { SUPPORT_STATUSES } = require('../../interface/supportFields');

exports.setSupportThreadStatusService = async (threadId, status) => {
  try {
    if (!threadId) return { success: false, message: 'threadId requis' };
    if (!SUPPORT_STATUSES.includes(status)) return { success: false, message: `Statut invalide : ${status}` };
    if (status === 'open') return await require('./ai/supportAgent.service').resumeThread(threadId);
    const thread = await repos.supportThreads.getThreadById(threadId);
    if (!thread) return { success: false, message: 'Discussion introuvable', notFound: true };
    return { success: true, data: await repos.supportThreads.updateThread(threadId, { status }) };
  } catch (error) {
    console.error('Erreur dans setSupportThreadStatusService:', error);
    return { success: false, message: error.message || String(error) };
  }
};
