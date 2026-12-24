/**
 * Écoute un événement envoyé par une app. À utiliser pour TOUS, au lieu de `socket.on` : le
 * contenu vient du réseau, et une erreur qui sort d'un événement n'est captée par personne.
 * Elle arrêterait le serveur, pour tout le monde.
 */
module.exports = (socket, event, handler) =>
  socket.on(event, async (...args) => {
    try {
      await handler(...args);
    } catch (err) {
      console.warn(`[socket] ${event} : ${err.message}`);
    }
  });
