// ============================================================================
// Netflix accounts Repository — Supabase (migration 123)
// Comptes Netflix de Yaammoo et leur utilisateur du moment (services/netflix/).
// ============================================================================
const { supabase } = require('../../config/supabase');
const { generateId } = require('../idGen');

const TABLE = 'netflix_accounts';
const USES = 'netflix_account_uses';

const COLUMNS = {
  qezalyId: 'qezaly_id',
  email: 'email',
  paidUntil: 'paid_until',
  status: 'status',
  requestId: 'request_id',
  userId: 'user_id',
  bonusId: 'bonus_id',
  endsAt: 'ends_at',
  orderReference: 'order_reference',
  orderRequestedAt: 'order_requested_at',
  secureTaskId: 'secure_task_id',
  attempts: 'attempts',
  nextCheckAt: 'next_check_at',
  alertedAt: 'alerted_at',
};
const toRow = fields => Object.fromEntries(Object.entries(fields).map(([k, v]) => [COLUMNS[k], v]));
const fromRow = r => (r ? { id: r.id, ...Object.fromEntries(Object.entries(COLUMNS).map(([k, c]) => [k, r[c]])) } : null);

const one = async query => {
  const { data, error } = await query.maybeSingle();
  if (error) throw error;
  return fromRow(data);
};
const many = async query => {
  const { data, error } = await query;
  if (error) throw error;
  return (data || []).map(fromRow);
};

exports.create = fields =>
  one(
    supabase
      .from(TABLE)
      .insert({ id: generateId(), ...toRow(fields) })
      .select('*')
  );
exports.getById = id => one(supabase.from(TABLE).select('*').eq('id', id));
exports.getByQezalyId = qezalyId => one(supabase.from(TABLE).select('*').eq('qezaly_id', qezalyId));

/** Comptes prêts, fin d'abonnement la plus proche d'abord. */
exports.listFree = () => many(supabase.from(TABLE).select('*').eq('status', 'free').order('paid_until', { ascending: true }));

/** Comptes à faire avancer : bonus terminé, abonnement à prolonger, ou étape à relire. */
exports.listDue = async nowIso => {
  const [ended, waiting] = await Promise.all([
    many(supabase.from(TABLE).select('*').eq('status', 'in_use').lte('ends_at', nowIso)),
    many(supabase.from(TABLE).select('*').in('status', ['preparing', 'in_use', 'securing']).lte('next_check_at', nowIso)),
  ]);
  return [...new Map([...ended, ...waiting].map(a => [a.id, a])).values()];
};

/** Écrit seulement si le compte est encore dans l'état `from` ; null si un autre appel est passé avant. */
exports.updateFrom = (id, from, fields) =>
  one(
    supabase
      .from(TABLE)
      .update({ ...toRow(fields), updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('status', from)
      .select('*')
  );

/** Historique : qui a utilisé quel compte, et quand. */
exports.recordUse = async ({ requestId, accountId, userId, bonusId, startsAt, endsAt }) => {
  const { error } = await supabase.from(USES).upsert({ request_id: requestId, account_id: accountId, user_id: userId, bonus_id: bonusId, starts_at: startsAt, ends_at: endsAt });
  if (error) throw error;
};
