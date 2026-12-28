// ============================================================================
// Users Repository — Supabase
// ============================================================================
const { supabase } = require('../../config/supabase');
const m = require('../mappers');

const TABLE = 'users';
const PUSH = 'user_push_tokens';

const fetchUserBundle = async userId => {
  if (!userId) return null;
  const [{ data: userRow, error: e1 }, { data: pushRows, error: e2 }] = await Promise.all([supabase.from(TABLE).select('*').eq('id', userId).maybeSingle(), supabase.from(PUSH).select('*').eq('user_id', userId)]);
  if (e1) throw e1;
  if (e2) throw e2;
  if (!userRow) return null;
  return m.user.fromSupabase(userRow, pushRows || []);
};

exports.getAllUsers = async () => {
  const { data: users, error } = await supabase.from(TABLE).select('*');
  if (error) throw error;
  if (!users || users.length === 0) return [];
  const ids = users.map(u => u.id);
  const { data: pushRows } = await supabase.from(PUSH).select('*').in('user_id', ids);
  return users.map(row =>
    m.user.fromSupabase(
      row,
      (pushRows || []).filter(t => t.user_id === row.id)
    )
  );
};

/** Ids des comptes administrateurs (alertes d'argent). */
exports.getAdminIds = async () => {
  const { data, error } = await supabase.from(TABLE).select('id').eq('is_admin', true);
  if (error) throw error;
  return (data || []).map(r => r.id);
};

exports.getUserById = async id => {
  const user = await fetchUserBundle(id);
  if (!user) throw new Error(`Aucun utilisateur trouvé avec l'ID : ${id}`);
  return user;
};

exports.getUserByIdSafe = async id => fetchUserBundle(id);

exports.createUser = async data => {
  const userId = data.uid || data.id;
  const payload = m.user.toSupabase({
    ...data,
    id: userId,
    createdAt: data.createdAt || new Date().toISOString(),
  });
  const { error } = await supabase.from(TABLE).upsert(payload, { onConflict: 'id' });
  if (error) throw error;
  return userId;
};

exports.saveUser = async (id, data) => {
  // Équivalent set(..., {merge:true}). On lit, on merge en mémoire, on réécrit
  // pour préserver les champs non envoyés.
  const existing = await supabase.from(TABLE).select('*').eq('id', id).maybeSingle();
  const current = existing.data ? m.user.fromSupabase(existing.data, []) : { id };
  const merged = { ...current, ...data, id };
  const payload = m.user.toSupabase({
    ...merged,
    updatedAt: new Date().toISOString(),
  });
  const { error } = await supabase.from(TABLE).upsert(payload, { onConflict: 'id' });
  if (error) throw error;
};

exports.updateUser = async (id, data) => {
  if (!data || Object.keys(data).length === 0) return;
  await exports.saveUser(id, data);
};

// ===== Push tokens multi-device =====

exports.addPushToken = async (userId, { token, platform, deviceId }) => {
  if (!token || !platform || !deviceId) {
    throw new Error('token, platform et deviceId sont requis');
  }
  if (platform !== 'ios' && platform !== 'android') {
    throw new Error('platform doit être "ios" ou "android"');
  }
  // Un appareil (ou un token) n'appartient qu'à UN compte : celui qui vient de
  // s'y connecter. ⚠️ Si la déconnexion précédente n'a pas pu retirer le token
  // (hors-ligne, session expirée), l'ancien compte gardait ce device et ses
  // notifications arrivaient chez le nouvel utilisateur.
  for (const [col, val] of [['device_id', deviceId], ['token', token]]) {
    const { error: eOld } = await supabase.from(PUSH).delete().neq('user_id', userId).eq(col, val);
    if (eOld) throw eOld;
  }

  // Upsert sur (user_id, device_id) → remplace l'entrée existante pour ce device
  const { error } = await supabase.from(PUSH).upsert(
    {
      user_id: userId,
      device_id: deviceId,
      token,
      platform,
      last_seen: new Date().toISOString(),
    },
    { onConflict: 'user_id,device_id' }
  );
  if (error) throw error;

  const { count } = await supabase.from(PUSH).select('*', { count: 'exact', head: true }).eq('user_id', userId);
  return { count: count || 0 };
};

exports.removePushToken = async (userId, { deviceId }) => {
  if (!deviceId) throw new Error('deviceId requis');
  const { data: removed, error: eDel } = await supabase.from(PUSH).delete().eq('user_id', userId).eq('device_id', deviceId).select();
  if (eDel) throw eDel;

  const { count } = await supabase.from(PUSH).select('*', { count: 'exact', head: true }).eq('user_id', userId);

  return { removed: (removed || []).length, count: count || 0 };
};

/** Retire tous les appareils d'un compte (boutique relais passée en pro). */
exports.clearPushTokens = async userId => {
  const { error } = await supabase.from(PUSH).delete().eq('user_id', userId);
  if (error) throw error;
};

exports.cleanStaleTokens = async (userId, staleTokens) => {
  if (!staleTokens || staleTokens.length === 0) return;
  await supabase.from(PUSH).delete().eq('user_id', userId).in('token', staleTokens);
};

// ===== Diffusion en masse (notifications boutique, migration 053) =====
// Lignes brutes `{ user_id, token, platform }` : l'appelant groupe par
// plateforme et rattache les tokens stales à leur user.

/** Tokens d'un lot d'utilisateurs (lot borné par l'appelant, ~200 ids). */
exports.getPushTokensForUsers = async userIds => {
  if (!userIds || userIds.length === 0) return [];
  const { data, error } = await supabase.from(PUSH).select('user_id, token, platform').in('user_id', userIds);
  if (error) throw error;
  return data || [];
};

/** Identité courte (nom, prénom, email, numéro) d'une liste d'utilisateurs. */
exports.getUserIdentities = async userIds => {
  if (!userIds || userIds.length === 0) return [];
  const { data, error } = await supabase.from(TABLE).select('id, nom, prenom, email, numero').in('id', userIds);
  if (error) throw error;
  return data || [];
};

/** Une page de TOUS les tokens, dans un ordre stable. */
exports.pagePushTokens = async (from, size) => {
  const { data, error } = await supabase
    .from(PUSH)
    .select('user_id, token, platform')
    .order('user_id')
    .order('device_id')
    .range(from, from + size - 1);
  if (error) throw error;
  return data || [];
};

/** Nombre total d'utilisateurs. */
exports.countUsers = async () => {
  const { count, error } = await supabase.from(TABLE).select('id', { count: 'exact', head: true });
  if (error) throw error;
  return count || 0;
};

exports.getUserByEmail = async email => {
  const { data, error } = await supabase.from(TABLE).select('*').eq('email', email).limit(1).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return fetchUserBundle(data.id);
};

exports.getUserByPhone = async phone => {
  const { data, error } = await supabase.from(TABLE).select('*').eq('numero', parseInt(phone, 10)).limit(1).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return fetchUserBundle(data.id);
};

// ============================================================================
// Recherche par numéro, plusieurs formes acceptées.
// ============================================================================
// `users.numero` est un BIGINT sans '+' : les comptes existants ont été créés
// avec le numéro LOCAL saisi par l'utilisateur (698087460), tandis que l'auth
// par téléphone normalise en E.164 (237698087460). Chercher une seule forme
// créerait un doublon de compte pour un utilisateur déjà inscrit.
exports.getUserByAnyPhone = async candidates => {
  const numeros = [...new Set((candidates || []).map(c => Number(String(c).replace(/\D/g, ''))).filter(Number.isSafeInteger))];
  if (!numeros.length) return null;

  // `.in()` peut renvoyer plusieurs lignes (même numéro sous deux formes) :
  // on prend la plus ancienne, qui est le compte d'origine.
  const { data, error } = await supabase.from(TABLE).select('*').in('numero', numeros).order('created_at', { ascending: true }).limit(1);
  if (error) throw error;
  if (!data || !data.length) return null;
  return fetchUserBundle(data[0].id);
};

// ============================================================================
// Suppression complète des données d'un utilisateur (RGPD / Apple 5.1.1(v)).
// Supprime la ligne users + toutes les données liées en BD. NE TOUCHE PAS à
// Firebase Auth (géré par le service, qui reste responsable de admin.auth()).
// user_push_tokens et menus se suppriment en cascade via FK ON DELETE CASCADE.
// ============================================================================
exports.deleteCascade = async uid => {
  if (!uid) throw new Error('uid requis');

  // CONSERVATION (CGU, Politique art. 9) : rien n'est effacé ici sauf la ligne
  // users (archivée par l'appelant dans account_archives). Commandes,
  // transactions, paiements, règlements, retraits, preuves CGU, numéros vérifiés,
  // notifications, demandes de bonus gardent leur `user_id` / `fastfood_id`
  // jusqu'à l'échéance du compte (10 ans si actif sur >= 1 an, sinon 90 jours),
  // puis `accountPurgeJob` efface tout.

  // Boutique : suppression DOUCE (deleted_at, migration 047) marquée
  // `deleted_reason = 'account'` (080) : restaurable par le propriétaire et
  // purgée seulement à l'échéance du compte (accountPurgeJob).
  const { data: ffs, error: ffErr } = await supabase.from('fastfoods').update({ deleted_at: new Date().toISOString(), deleted_reason: 'account' }).eq('user_id', uid).is('deleted_at', null).select('id');
  if (ffErr) console.warn(`[users.deleteCascade] fastfoods: ${ffErr.message}`);

  // Profil brut, archivé par l'appelant (account_archives) avant suppression.
  const { data: profile } = await supabase.from(TABLE).select('*').eq('id', uid).maybeSingle();

  // Enfin le profil (push tokens, positions, analytics, support : en cascade).
  const { error } = await supabase.from(TABLE).delete().eq('id', uid);
  if (error) throw error;
  return { uid, profile, fastFoodIds: (ffs || []).map(f => f.id) };
};
