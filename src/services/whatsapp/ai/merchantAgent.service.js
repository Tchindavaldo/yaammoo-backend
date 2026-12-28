// Agent IA des boutiques WhatsApp (OpenRouter). Un message texte libre ou une photo du numéro
// d'une boutique (fenêtre de 24 h ouverte par ce message) est traité par le modèle, qui voit
// toute la conversation récente, les commandes et les livreurs de la boutique, appelle les
// outils (agentTools.js, merchantDriverTools.js) puis répond. Les boutons, « LIVRÉ <id>
// <code> » et les templates restent gérés par merchantOrders / merchantTemplates : l'agent ne
// prend que ce qu'ils ne prennent pas. Le livreur a son propre agent (driverAgent.service).
// Enregistré par merchantOrders.registerMerchantOrderButtons. Doc : architecture/whatsapp-ai.md.
const repos = require('../../../repositories');
const { onText, onInbound, onMedia } = require('../webhookEvents.service');
const { getAiSettings } = require('../../settings/settings.service');
const wa = require('../whatsappModule.client');
const { shopsOfPhone } = require('../merchantChannel');
const { logInbound } = require('../conversationLog');
const { loadShopOrders } = require('./agentOrders');
const { systemPrompt, historyMessages } = require('./agentPrompt');
const tools = require('./agentTools');
const { converse, enqueue } = require('./agentLoop');
const seen = require('./seenMessages');
const { registerAiButtons } = require('./pendingActions.service');
const { registerVoiceNotes } = require('./voiceNotes');
const { storeImage, waitImages, attachRecentImages } = require('./merchantImages');
const { isAdminPhone } = require('../admin/adminAlerts.service');
const handoff = require('./handoffTool');
const { isGreeting } = require('../greeting');
const { sendShopHome } = require('./shopHome.service');
const { shopPayoutReady } = require('../merchantPayout');

const FALLBACK = "Je n'ai pas pu traiter votre message pour le moment. Utilisez les boutons des messages de commande, ou réessayez dans un instant.";

/** Contexte d'un tour : boutiques, commandes en cours (vue marchand), rechargeable après une action. */
const buildCtx = async (phone, shops, ai) => {
  const owner = shops[0]?.userId ? await repos.users.getUserByIdSafe(shops[0].userId) : null;
  const ctx = { phone, shops, owner, payoutReady: await shopPayoutReady(shops[0]), orders: [], views: [], counts: null, flags: {}, pageSize: ai.ordersPageSize };
  ctx.reload = async () => {
    const { raw, views, counts } = await loadShopOrders(shops);
    ctx.orders = raw;
    ctx.views = views;
    ctx.counts = counts;
  };
  await ctx.reload();
  return ctx;
};

/** Messages envoyés au modèle : système (consignes + état) puis historique de la conversation. */
const buildMessages = async (ctx, ai) => {
  const sinceIso = new Date(Date.now() - ai.retentionDays * 864e5).toISOString();
  const [history, pending] = await Promise.all([repos.waConversations.listByPhone(ctx.phone, { sinceIso, limit: ai.historyMax }), repos.waAiPendingActions.openByPhone(ctx.phone)]);
  const late = seen.lateRows(ctx.phone, history); // arrivés pendant la réponse précédente
  seen.mark(ctx.phone, history);
  const messages = [{ role: 'system', content: systemPrompt({ shops: ctx.shops, views: ctx.views, counts: ctx.counts, pending, pageSize: ctx.pageSize, payoutReady: ctx.payoutReady }) }, ...historyMessages(history)];
  // Photos reçues depuis la dernière réponse (carte du menu, photo d'un plat) : vues par le modèle.
  return attachRecentImages(seen.withLate(messages, late), history, late);
};

/**
 * Un message du marchand : boucle modèle / outils, puis réponse finale sur WhatsApp.
 * Marchand qui est aussi super-administrateur : outil handoff vers l'agent admin, qui répond
 * alors au même message (migration 100, handoffTool.js).
 */
const runAgent = async (event, shops, ai) => {
  await seen.settle(event); // photos d'affilée : lues ensemble
  if (seen.answered(event)) return; // déjà traité avec le message précédent
  await wa.markRead(event.messageId, true); // coches bleues + « en train d'écrire »
  await waitImages(event.from); // photos en cours de rangement : leur adresse doit être au journal
  const canHandoff = !event.handedOff && (await isAdminPhone(event.from));
  const ctx = await buildCtx(event.from, shops, ai);
  const messages = await buildMessages(ctx, ai);
  if (canHandoff) messages[0].content += `\n\n${handoff.rule('admin')}`;
  await converse({ event, ctx, messages, tools: canHandoff ? handoff.withHandoff(tools, 'admin') : tools, ai, fallback: FALLBACK });
  // Chargé ici : l'agent admin charge lui aussi ce fichier (passage de main).
  if (ctx.flags.handoff === 'admin') await require('../admin/adminAgent.service').runAdminAgent({ ...event, handedOff: true }, ai);
};
exports.runMerchantAgent = runAgent;

/**
 * Texte libre reçu : pris par l'agent si l'IA est active et que le numéro est celui d'une
 * boutique WhatsApp. Traité en arrière-plan (le module reçoit son 200 sans attendre le modèle).
 */
const onMerchantText = async event => {
  const ai = await getAiSettings();
  if (!ai.enabled) return false;
  const shops = await shopsOfPhone(event.from);
  if (!shops.length) return false;
  if (isGreeting(event.text)) enqueue(event.from, event.messageId, () => sendShopHome(event.from, shops));
  else enqueue(event.from, event.messageId, () => runAgent(event, shops, ai));
  return true;
};

/**
 * Photo reçue du numéro d'une boutique (carte du menu, photo d'un plat) : rangée dans le
 * storage (merchantImages.js) puis montrée à l'agent, comme un texte libre.
 */
const onMerchantImage = async event => {
  if (event.type !== 'image' || !event.media?.id) return false;
  const ai = await getAiSettings();
  if (!ai.enabled) return false;
  const shops = await shopsOfPhone(event.from);
  if (!shops.length) return false;
  storeImage(event);
  enqueue(event.from, event.messageId, () => runAgent(event, shops, ai));
  return true;
};

/** Journal de conversation, boutons Confirmer / Annuler, l'agent (avant celui du livreur), notes vocales, photos. */
exports.registerMerchantAgent = () => {
  onInbound(logInbound);
  registerAiButtons();
  onText(onMerchantText);
  registerVoiceNotes(); // note vocale (boutique, livreur, admin) : transcrite puis confirmée (voiceNotes.js)
  onMedia(onMerchantImage);
};
