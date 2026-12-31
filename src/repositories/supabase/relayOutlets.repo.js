// ============================================================================
// Relay outlets Repository — Supabase (migration 125)
// Autres points de vente d'une boutique relais (le principal vit dans relay_shops et
// fastfoods). Numéros privés, jamais servis à l'app. Utilisé par services/relay/relayOutlets.service.js.
// ============================================================================
const { supabase } = require('../../config/supabase');

const TABLE = 'relay_outlets';
const row = r => ({
  id: r.id,
  fastFoodId: r.fastfood_id,
  name: r.name,
  address: r.address,
  latitude: r.latitude,
  longitude: r.longitude,
  merchantPhone: r.merchant_phone,
  zones: r.zones || [],
  active: r.active,
});

const many = async query => {
  const { data, error } = await query;
  if (error) throw error;
  return (data || []).map(row);
};

/** Points de vente d'une boutique, actifs ou non, plus anciens d'abord. */
exports.listByFastFood = fastFoodId => many(supabase.from(TABLE).select('*').eq('fastfood_id', fastFoodId).order('created_at', { ascending: true }));

/** Point de vente ACTIF de ce numéro (E.164), null sinon. */
exports.getActiveByPhone = async merchantPhone => (await many(supabase.from(TABLE).select('*').eq('merchant_phone', merchantPhone).eq('active', true)))[0] || null;

/** Ce point ne reçoit plus de commandes. */
exports.deactivate = async id => {
  const { error } = await supabase.from(TABLE).update({ active: false, updated_at: new Date().toISOString() }).eq('id', id);
  if (error) throw error;
};
