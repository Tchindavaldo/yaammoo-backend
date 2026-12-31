// ============================================================================
// dishChoice/dishAsks — « Avez-vous ce plat ? », demandé avant que le client choisisse
// ============================================================================
// Une demande par plat montré au client. Trois canaux :
//   app       push + bouton « Oui, disponible » dans les notifications du restaurant
//   whatsapp  boutique qui gère ses commandes sur WhatsApp : boutons Oui / Non
//   relay     boutique relais : l'agent demande comme un client (réponse écrite ou vocale)
// WhatsApp : message libre seulement, donc fenêtre de 24 h ouverte. Fermée : rien n'est envoyé,
// le plat reste « en attente du restaurant », la commande suit son parcours normal si le client
// le choisit. Un refus retire le plat ; le suivant de la réserve est demandé à son tour.
// Doc : architecture/dish-choice.md.
// ============================================================================
const repos = require('../../../repositories');
const { notifyOrderEvent } = require('../../notification/helpers/notifyOrderEvent');
const { isPackaging } = require('../../relay/packaging');
const { onButton } = require('../../whatsapp/webhookEvents.service');
const { shopPhone, send, sendText } = require('../../whatsapp/merchantChannel');
const { visibleOptions, emitChoice } = require('./choiceView');

const THANKS = "Le client a choisi un autre plat. Merci d'avoir répondu.";

/** « 1 x Poulet pané (6 pièces), 1 x Bissap ». */
const dishText = o => [`${o.quantity} x ${o.name}${o.size ? ` (${o.size})` : ''}`, ...(o.kept || []).filter(k => !isPackaging(k.name)).map(k => `${k.quantity} x ${k.name}`)].join(', ');
const whenText = choice => (choice.previous?.delivery?.type === 'time' && choice.previous.delivery.time ? `pour ${choice.previous.delivery.time}` : 'maintenant');

const windowOpen = phone => require('../../whatsapp/admin/adminAlerts.service').windowOpen(phone);

async function askOne(choice, option) {
  const shop = await repos.fastfoods.getById(option.fastFoodId);
  if (!shop) return;
  const base = { choiceId: choice.id, optionKey: option.key, fastFoodId: shop.id };
  const what = dishText(option);
  const when = whenText(choice);

  if (shop.relayShop === true) {
    const relay = await repos.relayShops.getByFastFood(shop.id).catch(() => null);
    if (relay?.status !== 'alias') return;
    const phone = await require('../../relay/relayOutlets.service').phoneForZone(relay, choice.previous?.delivery?.zone);
    if (!phone || !(await windowOpen(phone))) return;
    const question = `Bonjour, est-ce que vous avez ${what} ${when} ?`;
    if (await repos.dishAsks.create({ ...base, channel: 'relay', phone, question })) await sendText(phone, question, 'relay');
    return;
  }

  const phone = await shopPhone(shop);
  if (phone) {
    if (!(await windowOpen(phone))) return;
    const question = `Un client cherche : ${what}, ${when}. L'avez-vous ?\nNe préparez rien : il choisit encore. Nous vous écrivons dès qu'il a choisi.`;
    const ask = await repos.dishAsks.create({ ...base, channel: 'whatsapp', phone, question });
    if (!ask) return;
    await send({ to: phone, type: 'interactive', reference: `dishask_${ask.id}`, interactive: { kind: 'buttons', body: question, buttons: [{ id: `${ask.id}:dish_yes`, title: 'Oui, disponible' }, { id: `${ask.id}:dish_no`, title: 'Non' }] } }, 'Demande de disponibilité');
    return;
  }

  const ask = await repos.dishAsks.create({ ...base, channel: 'app', question: what });
  if (!ask) return;
  await notifyOrderEvent({
    targetUserId: shop.userId,
    type: 'dish_ask',
    title: 'Avez-vous ce plat ?',
    body: `${what}, ${when}. Confirmez s'il est disponible. Ne préparez rien : le client choisit encore.`,
    route: '/(tabs)/notifications',
    audience: 'merchant',
    stored: { askId: ask.id },
  });
}

/** Demande chaque plat montré qui ne l'a pas encore été. */
async function askRestaurants(choice) {
  if (choice.trial) return;
  const asks = await repos.dishAsks.listByChoice(choice.id);
  const asked = new Set(asks.map(a => a.optionKey));
  for (const option of visibleOptions(choice, asks)) {
    if (!asked.has(option.key)) await askOne(choice, option).catch(e => console.error(`❌ [dishChoice] demande ${option.key} : ${e.message}`));
  }
}

/** Réponse d'un restaurant. `{ ok, message }` à lui montrer. */
async function answer(askId, available) {
  const ask = await repos.dishAsks.getById(askId);
  if (!ask) return { ok: false, status: 404, message: 'Demande introuvable.' };
  const choice = await repos.dishChoices.getById(ask.choiceId);
  if (choice?.state !== 'open' || !['asked', 'confirmed'].includes(ask.state)) {
    return ask.state === 'chosen' ? { ok: true, message: 'Le client a choisi votre plat : la commande est dans vos commandes.' } : { ok: false, status: 409, message: 'Le client a déjà choisi, ou la demande est terminée.' };
  }
  const saved = await repos.dishAsks.setState(ask.id, available ? 'confirmed' : 'refused', ['asked', 'confirmed']);
  if (!saved) return { ok: false, status: 409, message: 'Le client a déjà choisi, ou la demande est terminée.' };
  if (!available) await optionGone(choice);
  else await emitChoice(choice);
  return { ok: true, state: saved.state, message: available ? 'Vous avez confirmé. Ne préparez pas encore : nous vous prévenons dès que le client a choisi.' : "C'est noté, ce plat n'est plus proposé au client." };
}

/** Restaurant dans l'app : lit la demande (`read`) ou répond « Oui, disponible ». */
async function answerFromApp(askId, userId, { read = false } = {}) {
  const ask = await repos.dishAsks.getById(askId);
  const shop = ask && (await repos.fastfoods.getById(ask.fastFoodId));
  if (!ask || ask.channel !== 'app' || shop?.userId !== userId) return { ok: false, status: 404, message: 'Demande introuvable.' };
  return read ? { ok: true, state: ask.state } : answer(ask.id, true);
}

/** Un plat vient de disparaître : le suivant est demandé ; plus aucun plat = remboursement. */
async function optionGone(choice) {
  const asks = await repos.dishAsks.listByChoice(choice.id);
  if (!visibleOptions(choice, asks).length) return require('./dishChoice.service').closeWithRefund(choice, 'expired', { noDish: true });
  await askRestaurants(choice);
  await emitChoice(choice);
}

/** Plat devenu impossible au moment du choix (épuisé, prix, créneau) : retiré comme un refus. */
async function dropOption(choice, option) {
  const ask = (await repos.dishAsks.listByChoice(choice.id)).find(a => a.optionKey === option.key) || (await repos.dishAsks.create({ choiceId: choice.id, optionKey: option.key, fastFoodId: option.fastFoodId, channel: 'app', question: 'plat devenu indisponible' }));
  if (ask) await repos.dishAsks.setState(ask.id, 'refused', ['asked', 'confirmed']);
  await optionGone(choice);
}

/** Fin de la proposition : le plat pris, les autres remerciés s'ils avaient confirmé. */
async function closeAsks(choice, chosenKey = null) {
  for (const ask of await repos.dishAsks.listByChoice(choice.id)) {
    if (!['asked', 'confirmed'].includes(ask.state)) continue;
    const confirmed = ask.state === 'confirmed';
    const next = ask.optionKey === chosenKey ? 'chosen' : chosenKey ? 'not_chosen' : 'expired';
    if (!(await repos.dishAsks.setState(ask.id, next, [ask.state])) || next === 'chosen' || !confirmed) continue;
    const text = chosenKey ? THANKS : "Le client n'a finalement rien choisi. Merci d'avoir répondu.";
    try {
      if (ask.channel === 'relay') {
        if (await windowOpen(ask.phone)) await sendText(ask.phone, 'Finalement ce ne sera pas pour cette fois. Merci beaucoup !', 'relay');
      } else if (ask.channel === 'whatsapp') await sendText(ask.phone, text);
      else {
        const shop = await repos.fastfoods.getById(ask.fastFoodId);
        await notifyOrderEvent({ targetUserId: shop?.userId, type: 'dish_ask_closed', title: 'Demande terminée', body: `${ask.question} : ${text}`, route: '/(tabs)/notifications', audience: 'merchant' });
      }
    } catch (e) {
      console.warn(`[dishChoice] remerciement ${ask.id} : ${e.message}`);
    }
  }
}

/** Demandes encore ouvertes d'un marchand relais (état donné à l'agent relais). */
async function openForRelayPhone(phone) {
  const live = await repos.dishAsks.listLiveByPhone(phone, 'relay');
  const out = [];
  for (const a of live) if ((await repos.dishChoices.getById(a.choiceId))?.state === 'open') out.push(a);
  return out;
}

/** Boutons WhatsApp : seul le numéro interrogé répond. */
const handle = available => async ({ ref, event }) => {
  const ask = await repos.dishAsks.getById(ref);
  if (!ask || ask.phone !== event.from) return console.warn(`⚠️ [dishChoice] réponse ${ref} depuis un autre numéro`);
  const r = await answer(ask.id, available);
  await sendText(ask.phone, r.message);
};
const registerDishAskButtons = () => {
  onButton('dish_yes', handle(true));
  onButton('dish_no', handle(false));
};

module.exports = { askRestaurants, answer, answerFromApp,dropOption, closeAsks, openForRelayPhone, registerDishAskButtons };
