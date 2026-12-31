// Flux marchands « boutique WhatsApp » (marchand sans l'app) : nouvelle commande payée
// (template yam_nouvelle_commande), Accepter / Refuser, suivi des statuts par boutons,
// validation « LIVRÉ » et message du versement. Envoi commun : merchantChannel.js.
// notifyNewOrders : appelé par services/order/{createOrder,updateOrders.service}.js ;
// registerMerchantOrderButtons : appelé au démarrage (src/app.js). Doc : architecture/whatsapp.md.
const repos = require('../../repositories');
const { onButton, onText } = require('./webhookEvents.service');
const msg = require('./merchantMessages');
const { shopPhone, send, sendText, batchesOf, replyRecap } = require('./merchantChannel');
const { registerMerchantTemplateFlows } = require('./merchantTemplates.service');
const { nameOf, phoneOfUser } = require('./driver/driverDirectory');
const { shopPayoutReady, ASK: PAYOUT_ASK } = require('./merchantPayout');

// Statut attendu avant chaque action : un double clic ne fait pas avancer deux fois.
const EXPECTED = { accept: 'pending', refuse: 'pending', finished: 'processing', delivering: 'finished' };
/**
 * Nouvelles commandes payées d'une boutique, vue marchand (`total` = ce qu'il encaisse).
 * Un panier (`groupId`) = un seul message ; sinon un message par commande. Ne lève jamais.
 */
exports.notifyNewOrders = async (fastFoodId, merchantOrders) => {
  try {
    if (!fastFoodId || !merchantOrders?.length) return;
    const fastFood = await repos.fastfoods.getById(fastFoodId);
    // Boutique relais (migration 110) : l'agent relais commande au marchand à l'heure limite.
    if (fastFood?.relayShop === true) return await require('../relay/relayOrders.service').enqueue(fastFood, merchantOrders);
    const to = await shopPhone(fastFood);
    if (!to || !merchantOrders?.length) return;
    for (const [key, orders] of batchesOf(merchantOrders)) {
      const first = orders[0];
      const image = first.menu?.images?.[0] || fastFood.image;
      const amount = orders.reduce((s, o) => s + (Number(o.total) || 0), 0);
      await send(
        {
          to,
          type: 'template',
          reference: `order_${first.id}`,
          template: {
            name: 'yam_nouvelle_commande',
            language: 'fr',
            ...(image ? { headerMedia: { type: 'image', link: image } } : {}),
            bodyParams: [orders.map(msg.ref).join(', '), orders.map(msg.plats).join(' ; '), msg.livraison(first), msg.montant(amount)],
            buttons: [{ payload: `${key}:accept` }, { payload: `${key}:refuse` }],
          },
        },
        `Nouvelle commande ${key}`
      );
    }
  } catch (e) {
    console.error('❌ [WHATSAPP] notifyNewOrders', e);
  }
};

/** Commandes visées par un bouton : une commande (`<id>`) ou un panier (`g:<groupId>:<fastFoodId>`). */
const ordersOf = async ref => {
  if (ref.startsWith('g:')) {
    const [, groupId, fastFoodId] = ref.split(':');
    return groupId && fastFoodId ? repos.orders.getByGroup(groupId, fastFoodId) : [];
  }
  const order = await repos.orders.getById(ref);
  return order ? [order] : [];
};

const handle =
  action =>
  async ({ ref, event }) => {
    const orders = await ordersOf(ref);
    if (!orders.length) return console.warn(`⚠️ [WHATSAPP] Bouton ${action} : commande ${ref} introuvable`);
    const fastFood = await repos.fastfoods.getById(orders[0].fastFoodId);
    const to = await shopPhone(fastFood);
    // Seul le numéro WhatsApp de la boutique pilote ses commandes.
    if (!to || to !== event.from) return console.warn(`⚠️ [WHATSAPP] Bouton ${action} sur ${ref} depuis ${event.from} : pas le numéro de la boutique`);

    // Numéro OM / MoMo de la boutique non validé : aucune action avant (décision du 19/12/2026).
    if (!(await shopPayoutReady(fastFood))) return sendText(to, PAYOUT_ASK);

    const todo = orders.filter(o => o.status === EXPECTED[action]);
    if (!todo.length) return sendText(to, orders.map(o => `Commande n°${msg.ref(o)} : déjà ${msg.statusLabel(o.status)}.`).join('\n'));

    // Chargé ici : updateOrders appelle notifyNewOrders (dépendance circulaire sinon).
    const { updateOrders } = require('../order/updateOrders.service');
    const payload = todo.map(o => ({ id: o.id, fastFoodId: o.fastFoodId, ...(action === 'refuse' ? { status: 'cancelByFastFood' } : {}) }));
    const r = await updateOrders(payload, fastFood.userId);
    if (!r?.success) return sendText(to, `Commande n°${todo.map(msg.ref).join(', ')} : ${r?.message || 'mise à jour impossible'}.`);

    if (action === 'refuse') return sendText(to, `Commande n°${todo.map(msg.ref).join(', ')} refusée. Le client sera remboursé.`);

    await replyRecap(to, todo);
  };

// Message prérempli par le QR code du client : « LIVRÉ <orderId> <code> ».
const DELIVERED_RE = /^\s*LIVR[ÉE]E?\s+(\S+)\s+(\S+)/i;

/**
 * « LIVRÉ <id> <code> » reçu. Seul celui qui livre valide (contrôle dans confirmDelivery.service) :
 * le livreur assigné depuis SON numéro (sa part part alors sur son numéro OM / MoMo,
 * orderPayout.service), sinon le numéro de la boutique. true si c'était ce message.
 */
const onDeliveredText = async event => {
  const match = DELIVERED_RE.exec(event.text || '');
  if (!match) return false;
  const [, orderId, code] = match;
  const order = await repos.orders.getById(orderId);
  if (!order) {
    console.warn(`⚠️ [WHATSAPP] « LIVRÉ ${orderId} » de ${event.from} : commande inconnue`);
    await sendText(event.from, 'Validation refusée : commande inconnue.');
    return true;
  }
  // Chargé ici : confirmDelivery charge updateOrders, qui charge ce fichier.
  const { confirmDelivery } = require('../order/confirmDelivery.service');
  const r = await confirmDelivery({ orderId, code, senderPhone: event.from, channel: 'whatsapp' });
  await sendText(event.from, r.success ? `Commande n°${msg.ref(order)} : livraison validée.${payoutLine(r.payout)}` : `Commande n°${msg.ref(order)} : ${r.message}.`);
  // Livrée par le livreur : la boutique est prévenue (template, passe hors fenêtre de 24 h).
  if (order.driverId && r.success && !r.alreadyDelivered) {
    const { notifyDelivered } = require('./merchantTemplates.service');
    await notifyDelivered(r.order || order).catch(e => console.error(`❌ [WHATSAPP] yam_commande_livree ${order.id} : ${e.message}`));
  }
  return true;
};

/** Ligne « versement » de la réponse à « LIVRÉ » (orderPayout.service). */
const payoutLine = p => {
  if (p?.status === 'pending') return `\nVersement de ${p.sentAmount} FCFA en cours vers le ${p.phone}.`;
  if (p?.status === 'failed') return "\nLe versement n'a pas pu partir : l'équipe Yaammoo s'en occupe.";
  return '';
};

/**
 * Verdict du versement d'une commande (webhookPayout.service, kind 'order') : message au
 * marchand sur WhatsApp. Best-effort : hors fenêtre de 24 h, Meta refuse et c'est logué.
 */
exports.notifyOrderPayout = async (withdrawal, ok) => {
  const shop = withdrawal.fastFoodId ? await repos.fastfoods.getById(withdrawal.fastFoodId) : null;
  const to = await shopPhone(shop);
  const ref = msg.ref({ id: withdrawal.orderId || '' });
  if (!withdrawal.driverId) {
    if (to) await sendText(to, ok ? `Versement reçu : ${withdrawal.amount} FCFA envoyés sur le ${withdrawal.phone} (commande n°${ref}).` : `Le versement de ${withdrawal.amount} FCFA pour la commande n°${ref} a échoué. L'équipe Yaammoo le relance.`);
    return;
  }
  // Versé au livreur (boutique WhatsApp) : la boutique ET le livreur sont prévenus.
  const driver = await repos.users.getUserByIdSafe(withdrawal.driverId);
  const name = nameOf(driver);
  const driverTo = await phoneOfUser(driver);
  if (to) {
    await sendText(
      to,
      ok
        ? `Le livreur ${name} a reçu ${withdrawal.amount} FCFA sur le ${withdrawal.phone} pour la commande n°${ref} : c'est votre part, il doit vous la remettre.`
        : `Le versement de ${withdrawal.amount} FCFA au livreur ${name} pour la commande n°${ref} a échoué. L'équipe Yaammoo le relance.`
    );
  }
  if (driverTo) {
    await sendText(
      driverTo,
      ok
        ? `Vous avez reçu ${withdrawal.amount} FCFA sur le ${withdrawal.phone} pour la commande n°${ref} : c'est la part de la boutique ${shop?.name || ''}, à lui remettre.`
        : `Le versement de ${withdrawal.amount} FCFA pour la commande n°${ref} a échoué. Rescannez le QR code du client pour le relancer, sinon l'équipe Yaammoo s'en occupe.`
    );
  }
};

/** Abonne les boutons des messages marchands (payload `<ref>:<action>`), la validation « LIVRÉ »,
 * les flux par template (rappel, statut hors fenêtre : merchantTemplates.service), les flux
 * livreurs (driver/), puis les agents IA (marchand, puis livreur — en DERNIER). */
exports.registerMerchantOrderButtons = () => {
  for (const action of Object.keys(EXPECTED)) onButton(action, handle(action));
  onText(onDeliveredText);
  registerMerchantTemplateFlows();
  // Demande d'annulation du client (boutons Accepter / Refuser l'annulation, template hors fenêtre).
  require('./merchantCancelRequests.service').registerCancelRequestFlows();
  // Commande annulée ailleurs : « avez-vous ce plat ? » (boutons Oui / Non).
  require('../order/dishChoice/dishAsks.service').registerDishAskButtons();
  // Livreurs : bouton Je pars en livraison, templates hors fenêtre (bienvenue, course).
  require('./driver/driverAccounts.service').registerDriverAccountFlows();
  require('./driver/driverDeliveries.service').registerDriverDeliveryFlows();
  // Menu du jour : bouton « Voir mon menu », liste refusée hors fenêtre -> template.
  require('./menu/dailyMenu.service').registerDailyMenuFlows();
  // Agent admin (super-administrateurs) AVANT l'agent des boutiques : son texte lui revient.
  require('./admin/adminAgent.service').registerAdminAgent();
  // STOP d'un restaurant démarché (migration 115) : avant tous les agents des marchands.
  require('./outreach/outreachAgent.service').registerOutreachStop();
  // Marchand invité : fichiers originaux transmis à l'administrateur.
  require('./admin/recruitAgent.service').registerRecruitForward();
  // Notes vocales transcrites : avant les agents de démarchage et de recrutement, qui prennent tout autre média.
  require('./ai/voiceNotes').registerVoiceNotes();
  // Agent relais (marchands des boutiques relais, migration 109) : après l'agent admin.
  require('../relay/relayAgent.service').registerRelayAgent();
  // Agent de démarchage (migration 115) : après l'agent relais, avant celui de recrutement.
  require('./outreach/outreachAgent.service').registerOutreachAgent();
  // Agent de recrutement (marchands approchés par l'admin, migration 106) : après l'agent admin.
  require('./admin/recruitAgent.service').registerRecruitAgent();
  // Mode « app seule » (migration 102) : propose de réactiver WhatsApp, avant les agents.
  require('./channelMode.service').registerChannelModeFlows();
  require('./ai/merchantAgent.service').registerMerchantAgent();
  require('./ai/driverAgent.service').registerDriverAgent();
};
