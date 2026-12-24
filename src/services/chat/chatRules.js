// ============================================================================
// chatRules — règles pures du chat livreur <-> client (aucun accès base)
// ============================================================================
// Voir architecture/chat-livreur-client.md. L'app traduit les refus par `code`.
// ============================================================================

/**
 * Statuts où l'on peut écrire : la commande est payée et pas encore remise. Après la
 * livraison (ou une annulation) la conversation reste lisible.
 */
const OPEN_STATUSES = ['pending', 'processing', 'finished', 'delivering'];

/** Messages rendus par page. */
const PAGE_SIZE = 40;

/** Longueur de l'aperçu dans la notification. */
const PREVIEW_LENGTH = 120;

const REFUSALS = {
  unauthenticated: { status: 401, message: 'Connexion requise.' },
  order_not_found: { status: 404, message: 'Commande introuvable.' },
  not_participant: { status: 403, message: 'Cette conversation est réservée au livreur et au client de la commande.' },
  no_driver: { status: 409, message: 'Aucun livreur n’est encore attribué à cette commande.' },
  chat_closed: { status: 409, message: 'La livraison est terminée : vous ne pouvez plus écrire ici.' },
};

const refuse = code => ({ ...REFUSALS[code], code });

const otherSide = side => (side === 'driver' ? 'client' : 'driver');

/** Compte de ce côté de la conversation. */
const accountOf = ({ driverId, clientId }, side) => (side === 'driver' ? driverId : clientId);

/** `83000` → « 1:23 ». */
const clock = durationMs => {
  const seconds = Math.max(1, Math.round(durationMs / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

/** Texte de la notification : une ligne, coupée. */
const previewOf = message => {
  if (message.kind === 'voice') return `Note vocale (${clock(message.durationMs)})`;
  const line = message.text.replace(/\s+/g, ' ').trim();
  return line.length > PREVIEW_LENGTH ? `${line.slice(0, PREVIEW_LENGTH - 1)}…` : line;
};

/** Ce que l'app reçoit d'un message (réponses HTTP et socket). */
const messageView = ({ id, orderId, author, kind, text, audioUrl, durationMs, localId, createdAt }) => ({ id, orderId, author, kind, text, audioUrl, durationMs, localId, createdAt });

module.exports = { OPEN_STATUSES, PAGE_SIZE, refuse, otherSide, accountOf, previewOf, messageView };
