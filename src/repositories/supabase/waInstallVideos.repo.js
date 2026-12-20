// ============================================================================
// WA install videos Repository — Supabase (migration 106)
// Vidéos d'installation saisies en base, envoyées comme vidéo WhatsApp aux marchands recrutés.
// Utilisé par services/whatsapp/admin/recruit.service.js.
// ============================================================================
const { supabase } = require('../../config/supabase');

const TABLE = 'wa_install_videos';
const row = r => (r ? { key: r.key, title: r.title, description: r.description, url: r.url } : null);

/** Vidéos actives, dans l'ordre. */
exports.listActive = async () => {
  const { data, error } = await supabase.from(TABLE).select('*').eq('active', true).order('sort').order('created_at');
  if (error) throw error;
  return (data || []).map(row);
};

/** Une vidéo active par sa clé, null sinon. */
exports.getActive = async key => {
  const { data, error } = await supabase.from(TABLE).select('*').eq('key', key).eq('active', true).maybeSingle();
  if (error) throw error;
  return row(data);
};
