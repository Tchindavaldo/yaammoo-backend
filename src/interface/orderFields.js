const { menuFields } = require('./menuFields');

// interfaces/order.js
/** POST /order/:orderId/confirm-delivery — code lu dans le QR code du client. */
exports.ConfirmDeliveryFields = {
  code: { type: 'string', required: true }, // 6 caractères (casse et espaces ignorés)
};

exports.OrderFields = {
  id: { type: 'string', required: false },
  userId: { type: 'string', required: true },
  fastFoodId: { type: 'string', required: true },
  clientName: { type: 'string', required: false },
  createdAt: { type: 'string', required: false },
  updatedAt: { type: 'string', required: false },
  menu: { type: 'object', required: true, properties: menuFields },
  items: { type: 'array', required: false },
  total: { type: 'number', required: true },
  clientId: { type: 'string', required: false },
  periodKey: { type: 'string', required: false },
  // Commandes d'un même panier, à réafficher ensemble. Renseigné par le backend
  // au passage en `pending` — jamais envoyé par le client.
  groupId: { type: 'string', required: false },
  driverId: { type: 'string', required: false },
  selectedPriceIndex: { type: 'number', required: false },
  // Code du bonus livraison offerte présenté par le user. Champ d'ENTRÉE
  // uniquement : il est retiré avant persistance (le bonus appliqué est restitué
  // via `deliveryOffer`). Le backend retrouve le bonus — et son type — à partir
  // du code seul (`repos.bonusRequests.findByCode`) : on ne fait JAMAIS confiance
  // à un `type` fourni par le client. Déclaré ici parce que le validateur refuse
  // tout champ non listé.
  bonusCode: { type: 'string', required: false },
  // Régime de livraison de la boutique VU par le client à la création de la
  // commande ('fastfood' | 'platform', champ `deliveryBy` du home). Comparé au
  // régime actuel avant paiement (settlementPrecheck, `delivery_mode_changed`).
  // Conservé dans `extra_data`.
  deliveryBy: { type: 'string', required: false },
  // Posé par le backend (repriceCart) : article du panier dont le plat, le prix
  // choisi ou la zone/créneau n'existent plus. Le paiement est refusé.
  needsReview: { type: 'boolean', required: false },
  quantity: { type: 'number', required: true },
  userData: {
    type: 'object',
    required: true,
    properties: {
      firstName: { type: 'string', required: true },
      lastName: { type: 'string', required: true },
      email: { type: 'string', required: true },
      phoneNumber: { type: 'number', required: false }, // Sera validé comme obligatoire si delivery.status est true dans le validateur
      photoUrl: { type: 'string', required: false },
    },
  },
  extra: {
    type: 'array',
    required: true,
    items: {
      type: 'object',
      properties: {
        name: { type: 'string', required: true },
        status: { type: 'boolean', required: true },
        prix: { type: 'number', required: false },
        rawPrice: { type: 'number', required: false },
      },
    },
  },
  drink: {
    type: 'array',
    required: true,
    items: {
      type: 'object',
      properties: {
        name: { type: 'string', required: true },
        status: { type: 'boolean', required: true },
        prix: { type: 'number', required: false },
        rawPrice: { type: 'number', required: false },
        // Quantité PROPRE au drink (indépendante de `quantity` du plat). Entre
        // dans le total : un drink coché compte `prix × quantite`.
        quantite: { type: 'number', required: false },
      },
    },
  },
  status: { type: 'string', required: false, allowedValues: ['cancelByUser', 'cancelByFastFood', 'awaitingChoice', 'pending', 'pendingToBuy', 'processing', 'finished', 'delivering', 'delivered'] },
  delivery: {
    type: 'object',
    required: true,
    properties: {
      status: { type: 'boolean', required: true },
      date: { type: 'string', required: true },
      type: {
        type: 'string',
        required: false,
        allowedValues: ['express', 'time'],
      },
      // Livraison programmée (type = 'time') : heure de livraison.
      // Retrait (status !== true) : heure de récupération, OPTIONNELLE.
      // Format HH:MM validé dès qu'une heure est présente (validateOrder.js).
      time: {
        type: 'string',
        required: false,
      },
      zone: {
        type: 'string',
        required: false,
      },
      // Ville de livraison (nom de la table cities) : donne le code ville du numéro de
      // commande (migration 107). Absent (anciennes apps, sur place) : 1re ville de la boutique.
      city: {
        type: 'string',
        required: false,
      },
      prix: {
        type: 'number',
        required: false,
      },
      location: {
        type: 'string',
        required: false,
      },
      // Numéro de contact du client. REQUIS au paiement dans tous les cas :
      // retrait (validateOrder.js), livraison (validateDeliveryContact.js).
      phone: { type: 'string', required: false },
      voiceNoteUri: { type: 'string', required: false },
      record: { type: 'string', required: false },
      // Description du lieu. En livraison, REQUIS au paiement : `note`, OU `location` + `voiceNoteUri`
      // (validateDeliveryContact.js).
      note: { type: 'string', required: false },
    },
  },
};

// POST /order/:orderId/receipt-check (livraison sans scan) : réponse du client à
// « Avez-vous bien reçu la commande ? ». Voir architecture/orders.md (« Livraison sans scan »).
exports.receiptCheckFields = {
  received: { type: 'boolean', required: true },
};
