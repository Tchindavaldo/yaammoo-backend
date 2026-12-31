// ============================================================================
// Dish choices Repository — Supabase (migration 128)
// Commande non disponible : plats proposés au client. Utilisé par services/order/dishChoice/.
// ============================================================================
const { supabase } = require('../../config/supabase');
const { generateId } = require('../idGen');

const TABLE = 'dish_choices';

const row = r =>
  r
    ? {
        id: r.id,
        orderId: r.order_id,
        userId: r.user_id,
        fastFoodId: r.fastfood_id,
        state: r.state,
        budget: Number(r.budget) || 0,
        options: r.options || [],
        previous: r.previous || {},
        imageUrl: r.image_url,
        chosenKey: r.chosen_key,
        trial: r.trial === true,
        expiresAt: r.expires_at,
        notifiedAt: r.notified_at,
        closedAt: r.closed_at,
        createdAt: r.created_at,
      }
    : null;

const COLS = { state: 'state', options: 'options', imageUrl: 'image_url', chosenKey: 'chosen_key', notifiedAt: 'notified_at', closedAt: 'closed_at' };

/** Crée la proposition ; null si la commande en a déjà eu une (index unique). */
exports.create = async ({ orderId, userId, fastFoodId, budget, options, previous, expiresAt }) => {
  const { data, error } = await supabase
    .from(TABLE)
    .insert({ id: generateId(), order_id: orderId, user_id: userId, fastfood_id: fastFoodId, budget, options, previous, expires_at: expiresAt })
    .select('*')
    .single();
  if (error?.code === '23505') return null;
  if (error) throw error;
  return row(data);
};

exports.getById = async id => {
  const { data, error } = await supabase.from(TABLE).select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return row(data);
};

exports.getByOrder = async orderId => {
  const { data, error } = await supabase.from(TABLE).select('*').eq('order_id', orderId).maybeSingle();
  if (error) throw error;
  return row(data);
};

/** Propositions ouvertes (job) : `notNotified` = notification à envoyer, `expiredAt` = délai passé. */
exports.listOpen = async ({ notNotified = false, expiredAt = null, limit = 50 } = {}) => {
  let q = supabase.from(TABLE).select('*').eq('state', 'open');
  if (notNotified) q = q.is('notified_at', null);
  if (expiredAt) q = q.lte('expires_at', expiredAt);
  const { data, error } = await q.order('created_at', { ascending: true }).limit(limit);
  if (error) throw error;
  return (data || []).map(row);
};

/**
 * Met à jour. `fromState` : seulement si la ligne est encore dans cet état ;
 * `unnotified` : seulement si la notification n'est pas partie. Renvoie la ligne, ou null.
 */
exports.update = async (id, patch, { fromState = null, unnotified = false } = {}) => {
  const update = { updated_at: new Date().toISOString() };
  for (const [k, col] of Object.entries(COLS)) if (patch[k] !== undefined) update[col] = patch[k];
  let q = supabase.from(TABLE).update(update).eq('id', id);
  if (fromState) q = q.eq('state', fromState);
  if (unnotified) q = q.is('notified_at', null);
  const { data, error } = await q.select('*').maybeSingle();
  if (error) throw error;
  return row(data);
};
