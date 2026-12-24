// ============================================================================
// chatEvents — socket et push d'un nouveau message du chat livreur <-> client
// ============================================================================
// La push n'est PAS enregistrée dans la page Notifications : elle s'y ajouterait à
// chaque message. Les pastilles viennent du chat lui-même (`GET /chat`, socket).
// ============================================================================
const repos = require('../../repositories');
const { getIO } = require('../../socket');
const { displayName } = require('../call/callParties');
const { getUserTokens, cleanStaleTokens } = require('../notification/helpers/notifyOrderEvent');
const sendPushNotification = require('../notification/FCM/sendPushNotification.service');
const { otherSide, accountOf, previewOf, messageView } = require('./chatRules');

const WHO = { driver: 'Votre livreur', client: 'Votre client' };

/** Page ouverte par une version de l'app sans chat ; les autres ouvrent la conversation. */
const FALLBACK_ROUTE = { driver: '/account/driver-orders', client: '/(tabs)/cart?section=finished' };

/** Le message lui-même aux deux comptes (R24) : l'app l'affiche sans rien relire. */
const emitChatMessage = (chat, message, unread) => {
  ['driver', 'client'].forEach(side => {
    const data = { driverId: chat.driverId, clientId: chat.clientId, message: messageView(message), unread: side === message.author ? 0 : unread };
    try {
      getIO().to(accountOf(chat, side)).emit('chatMessage', { data });
    } catch (err) {
      console.warn(`[chat] socket : ${err.message}`);
    }
  });
};

const pushChatMessage = async (chat, message) => {
  const target = otherSide(message.author);
  const userId = accountOf(chat, target);
  const [{ fcm, apns }, [author]] = await Promise.all([getUserTokens(userId), repos.users.getUserIdentities([accountOf(chat, message.author)])]);
  if (fcm.length === 0 && apns.length === 0) return;
  const { tokensToDelete } = await sendPushNotification({
    tokens: fcm,
    apnsTokens: apns,
    title: [WHO[message.author], displayName(author)].filter(Boolean).join(' '),
    body: previewOf(message),
    // iPhone : les messages d'une même personne se rangent dans une seule pile.
    threadId: `chat-${chat.id}`,
    data: {
      type: 'chat_message',
      route: FALLBACK_ROUTE[target],
      orderId: message.orderId || '',
      driverId: chat.driverId,
      clientId: chat.clientId,
      audience: 'client',
      // Destinataire : l'app ignore le tap si un autre compte est connecté.
      userId,
    },
  });
  await cleanStaleTokens(userId, tokensToDelete);
};

/** Prévient l'autre personne. Le message est déjà enregistré : rien ici ne le fait échouer. */
const announceChatMessage = async (chat, message) => {
  const target = otherSide(message.author);
  const unread = await repos.chats.countUnread(chat, target).catch(() => 1);
  emitChatMessage(chat, message, unread);
  await pushChatMessage(chat, message);
};

module.exports = { announceChatMessage };
