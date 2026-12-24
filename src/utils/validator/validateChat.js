const { chatPageFields, sendMessageFields } = require('../../interface/chatFields');
const { isStoredFile } = require('../../services/storage/uploadFile.service');
const { validateFieldRules } = require('./validateFieldRules');

exports.validateChatPage = data => {
  const errors = validateFieldRules(chatPageFields, data);
  if (errors.length === 0 && data.before && Number.isNaN(Date.parse(data.before))) {
    errors.push({ field: 'before', message: '"before" doit être une date ISO 8601' });
  }
  return errors;
};

/** Un message porte un texte, ou une note vocale déposée chez nous avec sa durée. Jamais les deux. */
exports.validateSendMessage = data => {
  const errors = validateFieldRules(sendMessageFields, data);
  if (errors.length > 0) return errors;

  const hasText = !!data.text?.trim();
  const hasVoice = !!data.audioUrl;
  if (!data.localId.trim()) errors.push({ field: 'localId', message: 'Champ requis vide : localId' });
  if (hasText === hasVoice) errors.push({ field: 'text', message: 'Un message porte un texte ou une note vocale' });
  if (hasVoice && !isStoredFile(data.audioUrl, 'voiceNotes')) errors.push({ field: 'audioUrl', message: 'Note vocale inconnue' });
  if (hasVoice && !data.durationMs) errors.push({ field: 'durationMs', message: 'Durée de la note vocale manquante' });
  return errors;
};
