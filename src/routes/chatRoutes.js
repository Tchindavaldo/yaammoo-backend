// Chat livreur <-> client (architecture/chat-livreur-client.md). Swagger : docs/chatRoutes.docs.js.
const express = require('express');
const firebaseAuth = require('../middlewares/authMiddleware');
const { getUnreadChatsController, getChatMessagesController, sendChatMessageController, markChatReadController } = require('../controllers/chat/chat.controller');

const router = express.Router();

router.get('/', firebaseAuth, getUnreadChatsController);
router.get('/:orderId/messages', firebaseAuth, getChatMessagesController);
router.post('/:orderId/messages', firebaseAuth, sendChatMessageController);
router.post('/:orderId/read', firebaseAuth, markChatReadController);

module.exports = router;
