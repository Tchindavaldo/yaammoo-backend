// Payloads des events socket REÇUS de l'app. Voir architecture/socket-events.md.

/** `prove_user` — l'app prouve le compte auquel elle est connectée. */
exports.proveUserFields = {
  // Jeton Firebase, le même que l'en-tête `Authorization` des requêtes HTTP.
  token: { type: 'string', required: true, maxLength: 4096 },
};
