const { startCallFields, callDeviceFields, deviceOnlyFields, callSyncFields, callEndFields } = require('../../interface/callFields');
const { validateFieldRules } = require('./validateFieldRules');

/** Règles communes, plus : un champ requis ne peut pas être une chaîne vide. */
const validatorOf = fields => data => {
  const errors = validateFieldRules(fields, data);
  Object.keys(fields).forEach(field => {
    if (fields[field].required && data[field] === '') errors.push({ field, message: `Champ requis vide : ${field}` });
  });
  return errors;
};

exports.validateStartCall = validatorOf(startCallFields);
exports.validateCallDevice = validatorOf(callDeviceFields);
exports.validateDeviceOnly = validatorOf(deviceOnlyFields);
exports.validateCallSync = validatorOf(callSyncFields);
exports.validateCallEnd = validatorOf(callEndFields);
