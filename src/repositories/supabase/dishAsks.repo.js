// ============================================================================
// Dish asks Repository — Supabase (migration 128)
// « Avez-vous ce plat ? » posé aux restaurants avant le choix du client.
// Utilisé par services/order/dishChoice/.
// ============================================================================
const { supabase } = require('../../config/supabase');
const { generateId } = require('../idGen');

const TABLE = 'dish_asks';
const LIVE = ['asked', 'confirmed'];
exports.LIVE = LIVE;

const row = r =>
  r
    ? {
        id: r.id,
        choiceId: r.choice_id,
        optionKey: r.option_key,
        fastFoodId: r.fastfood_id,
        channel: r.channel,
        phone: r.phone,
        question: r.question,
        state: r.state,
        answeredAt: r.answered_at,
        createdAt: r.created_at,
      }
    : null;

/** Crée la demande ; null si ce plat a déjà été demandé pour cette proposition. */
exports.create = async ({ choiceId, optionKey, fastFoodId, channel, phone = null, question = null }) => {
  const { data, error } = await supabase
    .from(TABLE)
    .insert({ id: generateId(), choice_id: choiceId, option_key: optionKey, fastfood_id: fastFoodId, channel, phone, question })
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

exports.listByChoice = async choiceId => {
  const { data, error } = await supabase.from(TABLE).select('*').eq('choice_id', choiceId).order('created_at', { ascending: true });
  if (error) throw error;
  return (data || []).map(row);
};

/** Demandes d'un numéro WhatsApp encore utiles (posées ou confirmées), plus récentes d'abord. */
exports.listLiveByPhone = async (phone, channel = null) => {
  let q = supabase.from(TABLE).select('*').eq('phone', phone).in('state', LIVE);
  if (channel) q = q.eq('channel', channel);
  const { data, error } = await q.order('created_at', { ascending: false }).limit(10);
  if (error) throw error;
  return (data || []).map(row);
};

/** Change l'état, seulement depuis `fromStates`. Renvoie la ligne, ou null. */
exports.setState = async (id, state, fromStates = null) => {
  const update = { state, updated_at: new Date().toISOString() };
  if (state === 'confirmed' || state === 'refused') update.answered_at = update.updated_at;
  let q = supabase.from(TABLE).update(update).eq('id', id);
  if (fromStates) q = q.in('state', fromStates);
  const { data, error } = await q.select('*').maybeSingle();
  if (error) throw error;
  return row(data);
};
