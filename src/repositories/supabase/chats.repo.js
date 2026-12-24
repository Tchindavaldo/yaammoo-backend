// ============================================================================
// Chats Repository — Supabase (migration 112)
// ============================================================================
// `chats` : une conversation par couple livreur / client. `chat_messages` : ses
// messages. `side` = 'driver' ou 'client', le côté de celui qui agit.
//
// Dates posées par le backend (jamais par la base) : un message et une lecture se
// comparent sur la même horloge.
// ============================================================================
const { supabase } = require('../../config/supabase');
const { generateId } = require('../idGen');

const CHATS = 'chats';
const MESSAGES = 'chat_messages';
const UNIQUE_VIOLATION = '23505';

const READ_COLUMN = { driver: 'driver_read_at', client: 'client_read_at' };

/** Toujours `…Z` : une date rendue à l'app lui sert de curseur (`?before=`). */
const iso = value => (value ? new Date(value).toISOString() : null);

const chatFromRow = row =>
  row && {
    id: row.id,
    driverId: row.driver_id,
    clientId: row.client_id,
    readAt: { driver: iso(row.driver_read_at), client: iso(row.client_read_at) },
  };

const messageFromRow = row =>
  row && {
    id: row.id,
    chatId: row.chat_id,
    orderId: row.order_id,
    author: row.author,
    kind: row.kind,
    text: row.text ?? '',
    audioUrl: row.audio_url,
    durationMs: row.duration_ms,
    localId: row.local_id,
    createdAt: iso(row.created_at),
  };

/** Conversation de ce livreur avec ce client, ou `null`. */
const findByPair = async (driverId, clientId) => {
  const { data, error } = await supabase.from(CHATS).select('*').eq('driver_id', driverId).eq('client_id', clientId).maybeSingle();
  if (error) throw error;
  return chatFromRow(data);
};

/** Idem, créée si besoin. Deux premiers messages simultanés donnent la même conversation. */
const openForPair = async (driverId, clientId) => {
  const existing = await findByPair(driverId, clientId);
  if (existing) return existing;
  const { error } = await supabase.from(CHATS).upsert({ id: generateId(), driver_id: driverId, client_id: clientId }, { onConflict: 'driver_id,client_id', ignoreDuplicates: true });
  if (error) throw error;
  return findByPair(driverId, clientId);
};

/** Une page de messages, du plus récent au plus ancien. `before` = date du plus ancien déjà lu. */
const listMessages = async (chatId, { before, limit }) => {
  let q = supabase.from(MESSAGES).select('*').eq('chat_id', chatId);
  if (before) q = q.lt('created_at', before);
  const { data, error } = await q.order('created_at', { ascending: false }).limit(limit);
  if (error) throw error;
  return (data || []).map(messageFromRow);
};

/**
 * Ajoute un message. Un renvoi du même `localId` (réponse perdue par le téléphone) rend
 * le message déjà enregistré, `created: false`.
 * @returns {Promise<{ message: object, created: boolean }>}
 */
const addMessage = async ({ chatId, orderId, author, kind, text, audioUrl, durationMs, localId }) => {
  const { data, error } = await supabase
    .from(MESSAGES)
    .insert({
      id: generateId(),
      chat_id: chatId,
      order_id: orderId,
      author,
      kind,
      text: text ?? null,
      audio_url: audioUrl ?? null,
      duration_ms: durationMs ?? null,
      local_id: localId,
      created_at: new Date().toISOString(),
    })
    .select()
    .single();
  if (!error) return { message: messageFromRow(data), created: true };
  if (error.code !== UNIQUE_VIOLATION) throw error;
  const again = await supabase.from(MESSAGES).select('*').eq('chat_id', chatId).eq('local_id', localId).single();
  if (again.error) throw again.error;
  return { message: messageFromRow(again.data), created: false };
};

/** Tout ce qui est arrivé jusqu'à `at` est lu par ce côté. */
const markRead = async (chatId, side, at = new Date().toISOString()) => {
  const { error } = await supabase
    .from(CHATS)
    .update({ [READ_COLUMN[side]]: at })
    .eq('id', chatId);
  if (error) throw error;
};

/** Restreint une requête aux messages de l'AUTRE que ce côté n'a pas encore lus. */
const onlyUnread = (query, chat, side) => {
  const q = query.eq('chat_id', chat.id).eq('author', side === 'driver' ? 'client' : 'driver');
  return chat.readAt[side] ? q.gt('created_at', chat.readAt[side]) : q;
};

/** Nombre de messages non lus par ce côté. */
const countUnread = async (chat, side) => {
  const { count, error } = await onlyUnread(supabase.from(MESSAGES).select('id', { count: 'exact', head: true }), chat, side);
  if (error) throw error;
  return count || 0;
};

/** Le plus ancien message non lu par ce côté, ou `null`. */
const oldestUnread = async (chat, side) => {
  const { data, error } = await onlyUnread(supabase.from(MESSAGES).select('*'), chat, side).order('created_at', { ascending: true }).limit(1).maybeSingle();
  if (error) throw error;
  return messageFromRow(data);
};

/** Conversations d'un compte qui ont des messages non lus : `[{ driverId, clientId, unread }]`. */
const unreadByUser = async userId => {
  const { data, error } = await supabase.rpc('chat_unread_counts', { p_user_id: userId });
  if (error) throw error;
  return (data || []).map(row => ({ driverId: row.driver_id, clientId: row.client_id, unread: Number(row.unread) }));
};

module.exports = { findByPair, openForPair, listMessages, addMessage, markRead, countUnread, oldestUnread, unreadByUser };
