// ============================================================================
// Relay shops Repository — Supabase (migration 108)
// Boutiques relais : vrai nom et numéro WhatsApp du marchand, jamais servis à l'app.
// Utilisé par services/relay/relayShop.service.js et l'auth par téléphone.
// ============================================================================
const { supabase } = require('../../config/supabase');

const TABLE = 'relay_shops';
const row = r =>
  r
    ? {
        fastFoodId: r.fastfood_id,
        merchantPhone: r.merchant_phone,
        realName: r.real_name,
        status: r.status,
        createdBy: r.created_by,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      }
    : null;

/** La boutique relais de cette boutique, null sinon. */
exports.getByFastFood = async fastFoodId => {
  const { data, error } = await supabase.from(TABLE).select('*').eq('fastfood_id', fastFoodId).maybeSingle();
  if (error) throw error;
  return row(data);
};

/** La boutique relais de ce numéro de marchand (E.164), null sinon. */
exports.getByPhone = async merchantPhone => {
  const { data, error } = await supabase.from(TABLE).select('*').eq('merchant_phone', merchantPhone).maybeSingle();
  if (error) throw error;
  return row(data);
};

/** Boutiques relais, plus récentes d'abord. */
exports.list = async (limit = 50) => {
  const { data, error } = await supabase.from(TABLE).select('*').order('created_at', { ascending: false }).limit(limit);
  if (error) throw error;
  return (data || []).map(row);
};

exports.create = async ({ fastFoodId, merchantPhone, realName, createdBy }) => {
  const { data, error } = await supabase
    .from(TABLE)
    .insert({ fastfood_id: fastFoodId, merchant_phone: merchantPhone, real_name: realName ?? null, created_by: createdBy ?? null })
    .select('*')
    .single();
  if (error) throw error;
  return row(data);
};

/** Change le statut (alias | claimed). */
exports.setStatus = async (fastFoodId, status) => {
  const { error } = await supabase.from(TABLE).update({ status, updated_at: new Date().toISOString() }).eq('fastfood_id', fastFoodId);
  if (error) throw error;
};
