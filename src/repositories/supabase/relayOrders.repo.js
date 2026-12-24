// ============================================================================
// Relay order requests Repository — Supabase (migration 110)
// Commandes passées par l'agent relais au marchand d'une boutique relais : une ligne
// par commande et par boutique essayée. Utilisé par services/relay/relayOrders.service.js.
// ============================================================================
const { supabase } = require('../../config/supabase');
const { generateId } = require('../idGen');

const TABLE = 'relay_order_requests';
const OPEN = ['waiting', 'sent', 'confirmed'];
exports.OPEN = OPEN;

const row = r =>
  r
    ? {
        id: r.id,
        orderId: r.order_id,
        fastFoodId: r.fastfood_id,
        merchantPhone: r.merchant_phone,
        batchKey: r.batch_key,
        state: r.state,
        attempt: r.attempt,
        dueAt: r.due_at,
        sentAt: r.sent_at,
        remindedAt: r.reminded_at,
        confirmedAt: r.confirmed_at,
        lastFollowupAt: r.last_followup_at,
        readyAt: r.ready_at,
        payoutPhone: r.payout_phone,
        priceDelta: Number(r.price_delta) || 0,
        note: r.note,
        createdAt: r.created_at,
      }
    : null;

const COLS = { state: 'state', sentAt: 'sent_at', remindedAt: 'reminded_at', confirmedAt: 'confirmed_at', lastFollowupAt: 'last_followup_at', readyAt: 'ready_at', payoutPhone: 'payout_phone', priceDelta: 'price_delta', note: 'note' };

/** Crée une demande ouverte ; null si la commande en a déjà une (index unique). */
exports.create = async ({ orderId, fastFoodId, merchantPhone, batchKey, dueAt, attempt = 1, state = 'waiting', priceDelta = 0 }) => {
  const { data, error } = await supabase
    .from(TABLE)
    .insert({ id: generateId(), order_id: orderId, fastfood_id: fastFoodId, merchant_phone: merchantPhone, batch_key: batchKey, due_at: dueAt, attempt, state, price_delta: priceDelta })
    .select('*')
    .single();
  if (error?.code === '23505') return null;
  if (error) throw error;
  return row(data);
};

/** Demande ouverte d'une commande, null sinon. */
exports.getOpenByOrder = async orderId => {
  const { data, error } = await supabase.from(TABLE).select('*').eq('order_id', orderId).in('state', OPEN).maybeSingle();
  if (error) throw error;
  return row(data);
};

/** Toutes les demandes d'une commande, plus anciennes d'abord. */
exports.listByOrder = async orderId => {
  const { data, error } = await supabase.from(TABLE).select('*').eq('order_id', orderId).order('created_at', { ascending: true });
  if (error) throw error;
  return (data || []).map(row);
};

/** Demandes d'un marchand dans ces états (toutes, si states absent), plus récentes d'abord. */
exports.listByPhone = async (merchantPhone, states = null, limit = 50) => {
  let q = supabase.from(TABLE).select('*').eq('merchant_phone', merchantPhone);
  if (states) q = q.in('state', states);
  const { data, error } = await q.order('created_at', { ascending: false }).limit(limit);
  if (error) throw error;
  return (data || []).map(row);
};

/** Demandes dans un état (job), plus anciennes d'abord. `dueBefore` : seulement celles échues. */
exports.listByState = async (state, { dueBefore = null, limit = 200 } = {}) => {
  let q = supabase.from(TABLE).select('*').eq('state', state);
  if (dueBefore) q = q.lte('due_at', dueBefore);
  const { data, error } = await q.order('due_at', { ascending: true }).limit(limit);
  if (error) throw error;
  return (data || []).map(row);
};

/**
 * Met à jour une demande. `fromStates` : seulement si elle est encore dans l'un de ces
 * états (deux traitements croisés n'agissent qu'une fois). Renvoie la ligne, ou null.
 */
exports.update = async (id, patch, fromStates = null) => {
  const update = { updated_at: new Date().toISOString() };
  for (const [k, col] of Object.entries(COLS)) if (patch[k] !== undefined) update[col] = patch[k];
  let q = supabase.from(TABLE).update(update).eq('id', id);
  if (fromStates) q = q.in('state', fromStates);
  const { data, error } = await q.select('*').maybeSingle();
  if (error) throw error;
  return row(data);
};
