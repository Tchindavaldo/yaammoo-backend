// ============================================================================
// chatEvents — prévient l'autre personne d'un nouveau message (chat livreur <-> client)
// ============================================================================
// - socket `chatMessage` : le message lui-même, aux téléphones qui ont prouvé leur compte
//   (provenSockets.js) ;
// - push : une par message ;
// - page Notifications : l'app la charge à l'ouverture, jamais ses conversations. UNE ligne
//   par conversation non lue, sans le texte du message (`GET /notification/user` se lit
//   sans jeton).
// ============================================================================
const repos = require('../../repositories');
const { getIO } = require('../../socket');
const { displayName } = require('../call/callParties');
const { getUserTokens, cleanStaleTokens } = require('../notification/helpers/notifyOrderEvent');
const { postNotificationService } = require('../notification/request/postNotification.service');
const sendPushNotification = require('../notification/FCM/sendPushNotification.service');
const { emitToProven } = require('../socket/provenSockets');
const { otherSide, accountOf, previewOf, messageView } = require('./chatRules');

const WHO = { driver: 'Votre livreur', client: 'Votre client' };

/** Page ouverte par une version de l'app sans chat ; les autres ouvrent la conversation. */
const FALLBACK_ROUTE = { driver: '/account/driver-orders', client: '/(tabs)/cart?section=finished' };

/** Une conversation à l'écran est lue bien avant ce délai : elle ne laisse aucune ligne. */
const NOTICE_DELAY_MS = 10 * 1000;

/** « Votre livreur Paul » : l'auteur, tel que l'autre le connaît. */
const authorLabelOf = async (chat, message) => {
  const [author] = await repos.users.getUserIdentities([accountOf(chat, message.author)]);
  return [WHO[message.author], displayName(author)].filter(Boolean).join(' ');
};

/** Ce qu'une notification de message porte pour ouvrir la conversation. */
const linkOf = (chat, message) => ({
  type: 'chat_message',
  route: FALLBACK_ROUTE[otherSide(message.author)],
  orderId: message.orderId || '',
  driverId: chat.driverId,
  clientId: chat.clientId,
  audience: 'client',
});

/** Le message lui-même aux deux comptes (R24) : l'app l'affiche sans rien relire. */
const emitChatMessage = (chat, message, unread) => {
  ['driver', 'client'].forEach(side => {
    const data = { driverId: chat.driverId, clientId: chat.clientId, message: messageView(message), unread: side === message.author ? 0 : unread };
    try {
      emitToProven(getIO(), accountOf(chat, side), 'chatMessage', { data });
    } catch (err) {
      console.warn(`[chat] socket : ${err.message}`);
    }
  });
};

const pushChatMessage = async (chat, message) => {
  const userId = accountOf(chat, otherSide(message.author));
  const [{ fcm, apns }, title] = await Promise.all([getUserTokens(userId), authorLabelOf(chat, message)]);
  if (fcm.length === 0 && apns.length === 0) return;
  const { tokensToDelete } = await sendPushNotification({
    tokens: fcm,
    apnsTokens: apns,
    title,
    body: previewOf(message),
    // iPhone : les messages d'une même personne se rangent dans une seule pile.
    threadId: `chat-${chat.id}`,
    // Destinataire : l'app ignore le tap si un autre compte est connecté.
    data: { ...linkOf(chat, message), userId },
  });
  await cleanStaleTokens(userId, tokensToDelete);
};

/** Message toujours pas lu : il laisse sa ligne dans la page Notifications (la push est déjà partie). */
const keepUnreadNotice = async (chat, message) => {
  const reader = otherSide(message.author);
  const current = await repos.chats.findByPair(chat.driverId, chat.clientId);
  const oldest = current && (await repos.chats.oldestUnread(current, reader));
  // Lu entre-temps, ou un message plus ancien porte déjà la ligne de cette conversation.
  if (oldest?.id !== message.id) return;
  await postNotificationService({
    userId: accountOf(chat, reader),
    data: { ...linkOf(chat, message), title: 'Nouveau message', body: `${await authorLabelOf(chat, message)} vous a écrit.` },
  });
};

/** Prévient l'autre personne. Le message est déjà enregistré : rien ici ne le fait échouer. */
const announceChatMessage = async (chat, message) => {
  setTimeout(() => keepUnreadNotice(chat, message).catch(err => console.error(`[chat] ligne de notification ${message.id} : ${err.message}`)), NOTICE_DELAY_MS).unref();
  const unread = await repos.chats.countUnread(chat, otherSide(message.author)).catch(() => 1);
  emitChatMessage(chat, message, unread);
  await pushChatMessage(chat, message);
};

module.exports = { announceChatMessage };
