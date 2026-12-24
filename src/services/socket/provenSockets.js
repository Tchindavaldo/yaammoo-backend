// ============================================================================
// provenSockets — téléphones qui ont PROUVÉ leur compte sur le socket
// ============================================================================
// `prove_user` (accountHandler.js) vérifie le jeton Firebase et note le compte dans
// `socket.data`, que seul le serveur écrit. Le chat et les appels ne partent que vers
// ces sockets.
//
// On trie la room du compte au lieu d'en ouvrir une seconde : une room se rejoint par
// son nom, `socket.data` non.
// ============================================================================

/** Ce socket a-t-il prouvé être connecté à ce compte ? */
const isProven = (socket, userId) => !!userId && socket?.data?.provenUserId === userId;

const provenSocketsOf = (io, userId) => {
  const { sockets, adapter } = io.sockets;
  return [...(adapter.rooms.get(userId) || [])].map(id => sockets.get(id)).filter(socket => isProven(socket, userId));
};

/** Émet vers les téléphones de ce compte qui l'ont prouvé, et eux seuls. */
const emitToProven = (io, userId, event, payload) => provenSocketsOf(io, userId).forEach(socket => socket.emit(event, payload));

/** Ce compte a-t-il une app ouverte, joignable tout de suite ? */
const hasProvenSocket = (io, userId) => provenSocketsOf(io, userId).length > 0;

module.exports = { isProven, emitToProven, hasProvenSocket };
