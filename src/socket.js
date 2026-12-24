const accountHandler = require('./services/socket/accountHandler');
const notificationHandler = require('./services/notification/socket/notificationHandler');
const repos = require('./repositories');
const presence = require('./services/analytics/presence.service');

// src/socket.js
let io;

// Purge périodique de l'outbox (events délivrés + non délivrés > TTL).
const OUTBOX_PURGE_INTERVAL_MS = Number(process.env.OUTBOX_PURGE_INTERVAL_MS) || 6 * 60 * 60 * 1000; // 6h

module.exports = {
  init: server => {
    io = require('socket.io')(server, {
      cors: {
        origin: '*',
        methods: ['*'],
        allowedHeaders: ['*'],
        credentials: true,
      },
    });

    presence.closeOrphanConnections();

    io.on('connection', socket => {
      socket.on('disconnect', () => presence.onDisconnect(socket));

      accountHandler(socket, io);
      notificationHandler(socket, io);
    });

    // Purge périodique de l'outbox
    setInterval(() => {
      repos.outboxEvents.purge().catch(e => console.warn('[socket] outbox purge error:', e.message));
    }, OUTBOX_PURGE_INTERVAL_MS).unref?.();

    return io;
  },

  getIO: () => {
    if (!io) {
      throw new Error('Socket.io non initialisé !');
    }
    return io;
  },
};
