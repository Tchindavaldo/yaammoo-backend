// Validation d'un événement de Qezaly (POST /qezaly/webhook). Un champ inconnu est toléré :
// Qezaly peut en ajouter sans casser la réception.
const { QEZALY_EVENTS, qezalyEventFields } = require('../../interface/qezalyWebhookFields');

/** @returns {{ field: string, message: string }[]} */
module.exports = function validateQezalyEvent(event) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) return [{ field: 'body', message: 'Événement JSON attendu' }];
  const errors = [];
  for (const [field, rules] of Object.entries(qezalyEventFields)) {
    const value = event[field];
    if (value === undefined || value === '' || value === null) {
      if (rules.required) errors.push({ field, message: `Champ requis manquant : ${field}` });
    } else if (typeof value !== rules.type) {
      errors.push({ field, message: `Type invalide pour "${field}": attendu "${rules.type}", reçu "${typeof value}"` });
    }
  }
  if (!errors.length && !QEZALY_EVENTS.includes(event.event)) errors.push({ field: 'event', message: `event : ${QEZALY_EVENTS.join(', ')}` });
  return errors;
};
