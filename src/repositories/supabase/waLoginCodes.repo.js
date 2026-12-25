// ============================================================================
// WhatsApp Login Codes Repository — Supabase (migration 114)
// ============================================================================
// Dernier code de connexion envoyé depuis le numéro WhatsApp de Yaammoo, par numéro.
// Seule l'empreinte du code est stockée. Utilisé par services/auth/whatsappLoginCode.service.js.
// ============================================================================
const { supabase } = require('../../config/supabase');

const TABLE = 'wa_login_codes';

const fromSupabase = row =>
  row
    ? {
        phoneNumber: row.phone_number,
        id: row.id,
        codeHash: row.code_hash,
        attempts: row.attempts,
        resends: row.resends,
        status: row.status,
        expiresAt: row.expires_at,
        createdAt: row.created_at,
      }
    : null;

/** Un nouvel envoi remplace le code précédent de ce numéro. `resends` = renvois d'affilée (migration 116). */
exports.save = async ({ phoneNumber, id, codeHash, expiresAt, resends }) => {
  const { error } = await supabase.from(TABLE).upsert({ phone_number: phoneNumber, id, code_hash: codeHash, attempts: 0, resends, status: 'sent', expires_at: expiresAt, created_at: new Date().toISOString() }, { onConflict: 'phone_number' });
  if (error) throw error;
};

exports.getByPhone = async phoneNumber => {
  const { data, error } = await supabase.from(TABLE).select('*').eq('phone_number', phoneNumber).maybeSingle();
  if (error) throw error;
  return fromSupabase(data);
};

/**
 * Compte un essai AVANT la comparaison du code. `attempts` lu sert de garde : deux essais
 * simultanés ne peuvent pas compter pour un seul. @returns {Promise<boolean>} false = à relire.
 */
exports.takeAttempt = async ({ id, attempts }) => {
  const { data, error } = await supabase
    .from(TABLE)
    .update({ attempts: attempts + 1 })
    .eq('id', id)
    .eq('attempts', attempts)
    .select('id');
  if (error) throw error;
  return data.length > 0;
};

/** Consomme un code accepté (usage unique). @returns {Promise<boolean>} false = déjà utilisé. */
exports.consume = async id => {
  const { data, error } = await supabase.from(TABLE).delete().eq('id', id).select('id');
  if (error) throw error;
  return data.length > 0;
};

/** Marque l'envoi refusé, une seule fois. @returns {Promise<object|null>} la ligne, null si déjà traitée. */
exports.markFailed = async id => {
  const { data, error } = await supabase.from(TABLE).update({ status: 'failed' }).eq('id', id).eq('status', 'sent').select('*').maybeSingle();
  if (error) throw error;
  return fromSupabase(data);
};
