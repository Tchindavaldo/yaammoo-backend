// ============================================================================
// WA recruits Repository — Supabase (migration 106)
// Marchands approchés par l'agent admin WhatsApp (numéro, statut, note).
// Utilisé par services/whatsapp/admin/recruit.service.js et l'agent de recrutement.
// ============================================================================
const { supabase } = require('../../config/supabase');

const TABLE = 'wa_recruits';
const row = r => (r ? { phone: r.phone, name: r.name, status: r.status, note: r.note, invitedBy: r.invited_by, createdAt: r.created_at, updatedAt: r.updated_at } : null);

/** Le marchand approché de ce numéro E.164, null sinon. */
exports.get = async phone => {
  const { data, error } = await supabase.from(TABLE).select('*').eq('phone', phone).maybeSingle();
  if (error) throw error;
  return row(data);
};

/** Marchands approchés, plus récents d'abord. */
exports.list = async (limit = 30) => {
  const { data, error } = await supabase.from(TABLE).select('*').order('updated_at', { ascending: false }).limit(limit);
  if (error) throw error;
  return (data || []).map(row);
};

/** Crée ou met à jour (nom, statut, note, admin) ; les champs absents ne changent pas. */
exports.upsert = async ({ phone, name, status, note, invitedBy }) => {
  const patch = { phone, updated_at: new Date().toISOString() };
  if (name !== undefined) patch.name = name;
  if (status !== undefined) patch.status = status;
  if (note !== undefined) patch.note = note;
  if (invitedBy !== undefined) patch.invited_by = invitedBy;
  const { error } = await supabase.from(TABLE).upsert(patch, { onConflict: 'phone' });
  if (error) throw error;
};
