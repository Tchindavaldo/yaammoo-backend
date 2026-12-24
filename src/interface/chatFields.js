// Payloads du chat livreur <-> client. Voir architecture/chat-livreur-client.md.

/** `GET /chat/:orderId/messages` — paramètres d'URL. */
exports.chatPageFields = {
  // `createdAt` du plus ancien message déjà affiché. Absent : les derniers messages.
  before: { type: 'string', required: false, maxLength: 40 },
};

/** `POST /chat/:orderId/messages` — un texte OU une note vocale. L'auteur est le compte du jeton. */
exports.sendMessageFields = {
  // Identifiant donné par l'app : un renvoi du même message ne crée pas de double.
  localId: { type: 'string', required: true, maxLength: 64 },
  text: { type: 'string', required: false, maxLength: 2000 },
  // Adresse rendue par `POST /image/upload` (dossier `voiceNotes`).
  audioUrl: { type: 'string', required: false, maxLength: 500 },
  // L'app coupe l'enregistrement à 5 minutes ; quelques secondes de marge ici.
  durationMs: { type: 'number', required: false, min: 1, max: 310000 },
};
