// ============================================================================
// WA voice files Repository — Supabase (migrations 126, 127)
// Copie des notes vocales et vidéos reçues sur WhatsApp. Utilisé par services/whatsapp/ai/keptMedia.js.
// ============================================================================
const { supabase } = require('../../config/supabase');

const TABLE = 'wa_voice_files';
const row = r => (r ? { messageId: r.message_id, phone: r.phone, url: r.url, mimeType: r.mime_type, createdAt: r.created_at } : null);

exports.get = async messageId => {
  const { data, error } = await supabase.from(TABLE).select('*').eq('message_id', messageId).maybeSingle();
  if (error) throw error;
  return row(data);
};

/** Ajoute une copie. false si ce message en a déjà une. */
exports.add = async ({ messageId, phone, url, mimeType, createdAt }) => {
  const payload = { message_id: messageId, phone, url, mime_type: mimeType, ...(createdAt ? { created_at: createdAt } : {}) };
  const { data, error } = await supabase.from(TABLE).upsert(payload, { onConflict: 'message_id', ignoreDuplicates: true }).select('message_id');
  if (error) throw error;
  return (data || []).length > 0;
};

/** Fichiers d'un numéro reçus avant `beforeIso`, du plus ancien au plus récent (50 derniers). */
exports.listByPhone = async (phone, beforeIso) => {
  const { data, error } = await supabase.from(TABLE).select('*').eq('phone', phone).lt('created_at', beforeIso).order('created_at', { ascending: false }).limit(50);
  if (error) throw error;
  return (data || []).reverse().map(row);
};

/** Fichiers à effacer (100 au plus par passage). */
exports.listBefore = async beforeIso => {
  const { data, error } = await supabase.from(TABLE).select('*').lt('created_at', beforeIso).order('created_at').limit(100);
  if (error) throw error;
  return (data || []).map(row);
};

exports.remove = async messageId => {
  const { error } = await supabase.from(TABLE).delete().eq('message_id', messageId);
  if (error) throw error;
};
