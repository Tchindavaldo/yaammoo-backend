// ============================================================================
// Calls Repository — Supabase (migration 111)
// ============================================================================
// `calls` : une ligne par appel livreur <-> client. Chaque changement d'état est
// une écriture CONDITIONNELLE (`status` attendu dans le WHERE) : deux téléphones
// qui répondent ou raccrochent en même temps ne peuvent pas se contredire.
// Une transition refusée renvoie `null`, jamais une erreur.
// ============================================================================
const { supabase } = require('../../config/supabase');

const TABLE = 'calls';
const UNIQUE_VIOLATION = '23505';

const seconds = (from, to) => (from && to ? Math.max(0, Math.round((new Date(to) - new Date(from)) / 1000)) : null);

const fromRow = row =>
  row && {
    id: row.id,
    orderId: row.order_id,
    callerId: row.caller_id,
    calleeId: row.callee_id,
    callerRole: row.caller_role,
    callerDeviceId: row.caller_device_id,
    calleeDeviceId: row.callee_device_id,
    status: row.status,
    endReason: row.end_reason,
    endedBy: row.ended_by,
    createdAt: row.created_at,
    rangAt: row.rang_at,
    acceptedAt: row.accepted_at,
    endedAt: row.ended_at,
    callerSeenAt: row.caller_seen_at,
    calleeSeenAt: row.callee_seen_at,
    durationSeconds: seconds(row.accepted_at, row.ended_at),
  };

/** Crée l'appel. `null` = un appel est déjà en cours pour cette commande. */
exports.create = async ({ id, orderId, callerId, calleeId, callerRole, callerDeviceId }) => {
  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from(TABLE)
    .insert({
      id,
      order_id: orderId,
      caller_id: callerId,
      callee_id: calleeId,
      caller_role: callerRole,
      caller_device_id: callerDeviceId,
      status: 'ringing',
      created_at: now,
      caller_seen_at: now,
    })
    .select()
    .single();
  if (error?.code === UNIQUE_VIOLATION) return null;
  if (error) throw error;
  return fromRow(data);
};

exports.getById = async id => {
  const { data, error } = await supabase.from(TABLE).select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return fromRow(data);
};

/** Appels en cours, tous comptes confondus (nettoyage des appels morts). */
exports.getActive = async () => {
  const { data, error } = await supabase.from(TABLE).select('*').neq('status', 'ended');
  if (error) throw error;
  return (data || []).map(fromRow);
};

/** Appels en cours où l'un de ces comptes est appelant ou appelé. */
exports.getActiveByUsers = async userIds => (await exports.getActive()).filter(c => userIds.includes(c.callerId) || userIds.includes(c.calleeId));

exports.countByOrder = async orderId => {
  const { count, error } = await supabase.from(TABLE).select('id', { count: 'exact', head: true }).eq('order_id', orderId);
  if (error) throw error;
  return count || 0;
};

const update = async (id, patch, narrow) => {
  const { data, error } = await narrow(supabase.from(TABLE).update(patch).eq('id', id)).select().maybeSingle();
  if (error) throw error;
  return fromRow(data);
};

/** Signe de vie d'un côté (`caller` | `callee`). `null` = appel déjà terminé. */
exports.touch = (id, side) => update(id, { [`${side}_seen_at`]: new Date().toISOString() }, q => q.neq('status', 'ended'));

/** Le téléphone de l'appelé sonne vraiment. `null` = déjà noté, ou plus en sonnerie. */
exports.markRinging = id => update(id, { rang_at: new Date().toISOString() }, q => q.eq('status', 'ringing').is('rang_at', null));

/** L'appelé décroche. `null` = appel terminé, ou déjà décroché. */
exports.accept = (id, calleeDeviceId) => {
  const now = new Date().toISOString();
  return update(id, { status: 'accepted', accepted_at: now, callee_seen_at: now, callee_device_id: calleeDeviceId || null }, q => q.eq('status', 'ringing'));
};

/** Décroché constaté par l'appelant avant le message de l'appelé : on complète son téléphone. */
exports.claimDevice = (id, calleeDeviceId) => update(id, { callee_device_id: calleeDeviceId }, q => q.eq('status', 'accepted').is('callee_device_id', null));

/** Termine un appel resté dans l'état `from`. `null` = son état a changé entre-temps. */
exports.end = (id, { reason, by, from }) => update(id, { status: 'ended', end_reason: reason, ended_by: by, ended_at: new Date().toISOString() }, q => q.eq('status', from));
