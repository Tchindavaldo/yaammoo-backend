// ============================================================================
// dishChoice/choiceView — Ce que l'app affiche d'une proposition de plats
// ============================================================================
// 3 plats au plus, dans l'ordre de ressemblance. Un plat refusé par son restaurant disparaît,
// le suivant de la réserve prend sa place. État d'un plat = réponse du restaurant (dish_asks).
// Utilisé par openChoice, dishAsks, dishChoice.service et dishNotify.
// ============================================================================
const { getIO } = require('../../../socket');
const { reliableEmit } = require('../../../utils/reliableEmit');
const repos = require('../../../repositories');

const SHOWN = 3;

/** Les plats montrés au client (refusés retirés). */
const visibleOptions = (choice, asks) => {
  const refused = new Set((asks || []).filter(a => a.state === 'refused').map(a => a.optionKey));
  return (choice.options || []).filter(o => !refused.has(o.key)).slice(0, SHOWN);
};

/** Vue complète renvoyée à l'app (route et socket `dishChoice.updated`). */
const toView = (choice, asks = []) => {
  const stateOf = new Map(asks.map(a => [a.optionKey, a.state]));
  const chosen = choice.chosenKey ? choice.options.find(o => o.key === choice.chosenKey) : null;
  return {
    id: choice.id,
    orderId: choice.orderId,
    state: choice.state,
    trial: choice.trial,
    expiresAt: choice.expiresAt,
    closedAt: choice.closedAt,
    paid: choice.budget,
    previous: choice.previous,
    imageUrl: choice.imageUrl,
    chosenKey: choice.chosenKey,
    options: (chosen ? [chosen] : visibleOptions(choice, asks)).map(o => ({ ...o, status: ['confirmed', 'chosen'].includes(stateOf.get(o.key)) || (choice.trial && o.status === 'confirmed') ? 'confirmed' : 'asked' })),
  };
};

/** Envoie la proposition à jour au client (le socket porte la donnée, R24). */
const emitChoice = async choice => {
  const asks = choice.trial ? [] : await repos.dishAsks.listByChoice(choice.id);
  const view = toView(choice, asks);
  reliableEmit(getIO(), choice.userId, 'dishChoice.updated', { choice: view }).catch(e => console.warn(`[dishChoice] socket ${choice.id} : ${e.message}`));
  return view;
};

module.exports = { visibleOptions, toView, emitChoice };
