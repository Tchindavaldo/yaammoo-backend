// ============================================================================
// chat.service — conversation du livreur et du client d'une commande (`/chat`)
// ============================================================================
// On y entre toujours par une commande : elle prouve qui parle à qui. L'identité vient du
// jeton Firebase, jamais du corps. Voir architecture/chat-livreur-client.md.
// ============================================================================
const repos = require('../../repositories');
const { callerRoleOf } = require('../call/callRules');
const { isOnline } = require('../call/callEvents');
const { displayName } = require('../call/callParties');
const { getUserTokens } = require('../notification/helpers/notifyOrderEvent');
const { OPEN_STATUSES, PAGE_SIZE, refuse, otherSide, accountOf, messageView } = require('./chatRules');
const { announceChatMessage } = require('./chatEvents');

/**
 * Le compte connecté est-il le livreur ou le client de cette commande ?
 * @returns {Promise<{ refusal: object } | { side: 'driver'|'client', driverId: string, clientId: string }>}
 */
const participantOf = async (uid, orderId) => {
  if (!uid) return { refusal: refuse('unauthenticated') };
  const order = await repos.orders.getById(orderId);
  if (!order) return { refusal: refuse('order_not_found') };
  const side = callerRoleOf(order, uid);
  if (!side) return { refusal: refuse('not_participant') };
  if (!order.driverId) return { refusal: refuse('no_driver') };
  // Livreur qui a commandé pour lui-même : personne à qui écrire.
  if (order.driverId === order.userId) return { refusal: refuse('not_participant') };
  return { side, driverId: order.driverId, clientId: order.userId };
};

/** On écrit tant que ce livreur a une commande à remettre à ce client. */
const canWrite = ({ driverId, clientId }) => repos.orders.existsForDriverAndClient(driverId, clientId, OPEN_STATUSES);

/** La personne en face. `reachable` : son app peut la prévenir (sinon, l'appeler). */
const peerOf = async party => {
  const role = otherSide(party.side);
  const userId = accountOf(party, role);
  const [[identity], { fcm, apns }] = await Promise.all([repos.users.getUserIdentities([userId]), getUserTokens(userId)]);
  return { role, name: displayName(identity), reachable: fcm.length > 0 || apns.length > 0 || isOnline(userId) };
};

/** `GET /chat` — messages non lus du compte, par conversation. */
exports.getUnreadChats = async uid => {
  if (!uid) return refuse('unauthenticated');
  return { status: 200, data: await repos.chats.unreadByUser(uid) };
};

/** `GET /chat/:orderId/messages` — une page de messages (du plus récent au plus ancien) et l'état du chat. */
exports.getChatMessages = async (uid, orderId, { before }) => {
  const party = await participantOf(uid, orderId);
  if (party.refusal) return party.refusal;
  const { driverId, clientId } = party;

  const [chat, writable, peer] = await Promise.all([repos.chats.findByPair(driverId, clientId), canWrite(party), peerOf(party)]);
  const rows = chat ? await repos.chats.listMessages(chat.id, { before, limit: PAGE_SIZE + 1 }) : [];
  return {
    status: 200,
    data: {
      driverId,
      clientId,
      side: party.side,
      canWrite: writable,
      peer,
      messages: rows.slice(0, PAGE_SIZE).map(messageView),
      hasMore: rows.length > PAGE_SIZE,
    },
  };
};

/**
 * `POST /chat/:orderId/messages` — texte ou note vocale. Répond dès que le message est
 * enregistré ; l'autre personne est prévenue en parallèle.
 */
exports.sendChatMessage = async (uid, orderId, { localId, text, audioUrl, durationMs }) => {
  const party = await participantOf(uid, orderId);
  if (party.refusal) return party.refusal;
  if (!(await canWrite(party))) return refuse('chat_closed');

  const chat = await repos.chats.openForPair(party.driverId, party.clientId);
  const content = audioUrl ? { kind: 'voice', audioUrl, durationMs: Math.round(durationMs) } : { kind: 'text', text: text.trim() };
  const { message, created } = await repos.chats.addMessage({ chatId: chat.id, orderId, author: party.side, localId, ...content });

  // Un renvoi du même message n'est pas annoncé une seconde fois.
  if (created) {
    const failed = err => console.error(`[chat] message ${message.id} : ${err.message}`);
    // Écrire, c'est avoir lu ce qui précède.
    repos.chats.markRead(chat.id, party.side, message.createdAt).catch(failed);
    announceChatMessage(chat, message).catch(failed);
  }
  return { status: 201, data: messageView(message) };
};

/** `POST /chat/:orderId/read` — la conversation est ouverte à l'écran : tout est lu. */
exports.markChatRead = async (uid, orderId) => {
  const party = await participantOf(uid, orderId);
  if (party.refusal) return party.refusal;
  const chat = await repos.chats.findByPair(party.driverId, party.clientId);
  if (chat) await repos.chats.markRead(chat.id, party.side);
  return { status: 200, data: { driverId: party.driverId, clientId: party.clientId, unread: 0 } };
};
