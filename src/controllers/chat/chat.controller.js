// ============================================================================
// Chat livreur <-> client — routes `/chat`
// ============================================================================
// Un client toléré sans jeton (`req.legacyNoAuth`) n'a pas de `req.user` : le service
// répond alors 401, jamais une conversation anonyme.
// ============================================================================
const { handleRequest } = require('../handleRequest');
const { validateChatPage, validateSendMessage } = require('../../utils/validator/validateChat');
const { getUnreadChats, getChatMessages, sendChatMessage, markChatRead } = require('../../services/chat/chat.service');

exports.getUnreadChatsController = handleRequest('getUnreadChats', null, req => getUnreadChats(req.user?.uid));

exports.getChatMessagesController = handleRequest(
  'getChatMessages',
  validateChatPage,
  (req, page) => getChatMessages(req.user?.uid, req.params.orderId, page),
  req => req.query
);

exports.sendChatMessageController = handleRequest('sendChatMessage', validateSendMessage, (req, payload) => sendChatMessage(req.user?.uid, req.params.orderId, payload));

exports.markChatReadController = handleRequest('markChatRead', null, req => markChatRead(req.user?.uid, req.params.orderId));
