// interface/qezalyWebhookFields.js
// Événements envoyés par Qezaly à POST /qezaly/webhook (comptes Netflix des bonus).
// Contrat : qezaly-backend/API.md (« Partenaires »), architecture/bonus-netflix.md.

exports.QEZALY_EVENTS = ['account.changed', 'account.code', 'account.reminder'];

exports.qezalyEventFields = {
  event: { type: 'string', required: true },
  account_id: { type: 'string', required: true }, // identifiant du compte chez Qezaly
  kind: { type: 'string', required: false, nullable: true }, // account.code : 'code' ou 'link'
  code: { type: 'string', required: false, nullable: true },
  link: { type: 'string', required: false, nullable: true },
  stage: { type: 'number', required: false, nullable: true }, // account.reminder : 1 fin proche, 2 dernier jour, 3 terminé
  paid_until: { type: 'string', required: false, nullable: true }, // fin de l'abonnement (ISO)
};
