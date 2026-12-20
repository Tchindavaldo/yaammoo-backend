// Question « Avez-vous bien reçu la commande ? » posée au client (livraison sans scan,
// receiptCheck.service, étape ask). Trois canaux, décision du 20/12/2026 :
//   - notification `order_receipt_check` (une par commande, `orderId` gardé dans la
//     notification) : l'app l'affiche dans la page Notifications avec Oui / Non ;
//   - message du support dans un fil « Confirmation de réception » (un par client) : il peut
//     répondre par écrit, l'agent du support note la réponse (outil confirm_receipt) ;
//   - template WhatsApp yam_confirmation_reception (whatsapp/clientReceipt.service).
// Doc : architecture/orders.md (« Livraison sans scan »).
const repos = require('../../repositories');
const msg = require('../whatsapp/merchantMessages');
const { notifyOrderEvent } = require('../notification/helpers/notifyOrderEvent');
const { emitSupportMessage } = require('../support/emitSupportMessage');
const { askOnWhatsapp } = require('../whatsapp/clientReceipt.service');

const day = o => {
  const d = new Date(o.updatedAt || o.createdAt);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('fr-FR', { timeZone: 'Africa/Douala', day: '2-digit', month: '2-digit' });
};

/** Texte du message du support : une ou plusieurs commandes du même client. */
const chatText = (orders, names) => {
  const one = o => `n°${msg.ref(o)} (${msg.plats(o)}) de ${names.get(o.fastFoodId)}`;
  const intro =
    orders.length === 1
      ? `Bonjour, la boutique indique vous avoir livré la commande ${one(orders[0])}, mais le QR code n'a pas pu être scanné.`
      : `Bonjour, les boutiques indiquent vous avoir livré ces commandes, mais le QR code n'a pas pu être scanné :\n${orders.map(o => `- ${one(o)}`).join('\n')}`;
  return `${intro}\n\n${orders.length === 1 ? "L'avez-vous bien reçue ?" : 'Les avez-vous bien reçues ?'} Répondez ici par oui ou non${orders.length > 1 ? ' pour chaque commande' : ''}, ou directement depuis la notification.`;
};

/**
 * Pose la question à UN client pour `orders` (toutes à lui). `names` : fastFoodId -> nom.
 * @returns {Promise<Map<string, { threadId, waPhone, waSent }>>}
 */
exports.askClient = async (orders, names) => {
  const userId = orders[0].userId;
  const text = chatText(orders, names);
  let threadId = null;
  try {
    const thread = await repos.supportThreads.createThread({
      userId,
      fastFoodId: null,
      topic: 'assistance',
      title: 'Confirmation de réception',
      status: 'open',
      unreadCount: 1,
      supportUnreadCount: 0,
      lastMessage: text,
    });
    const message = await repos.supportThreads.createMessage({ threadId: thread.id, author: 'support', text });
    emitSupportMessage({ userId, thread, message });
    threadId = thread.id;
  } catch (e) {
    console.error(`❌ [RECEPTION] fil support ${userId} : ${e.message}`);
  }

  const out = new Map();
  for (const o of orders) {
    const shop = names.get(o.fastFoodId);
    await notifyOrderEvent({
      targetUserId: userId,
      type: 'order_receipt_check',
      title: 'Avez-vous reçu votre commande ?',
      body: `Commande n°${msg.ref(o)} (${msg.plats(o)}) de ${shop} : le QR code n'a pas pu être scanné. Répondez Oui ou Non.`,
      orderId: o.id,
      route: '/(tabs)/notifications',
      stored: { orderId: o.id },
    }).catch(e => console.warn(`[RECEPTION] push ${o.id} : ${e.message}`));
    const wa = await askOnWhatsapp(o, shop, day(o)).catch(e => {
      console.error(`❌ [RECEPTION] WhatsApp ${o.id} : ${e.message}`);
      return { phone: null, sent: false };
    });
    out.set(o.id, { threadId, waPhone: wa.phone, waSent: wa.sent });
  }
  return out;
};
