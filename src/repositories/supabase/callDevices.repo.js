// ============================================================================
// Call Devices Repository — Supabase (migration 111)
// ============================================================================
// `user_call_devices` : téléphones qui savent SONNER pour un appel (jeton VoIP
// sur iPhone, jeton FCM sur Android). Un téléphone n'appartient qu'à un compte :
// le dernier qui s'y est connecté.
// ============================================================================
const { supabase } = require('../../config/supabase');

const TABLE = 'user_call_devices';

const fromRow = row =>
  row && {
    deviceId: row.device_id,
    userId: row.user_id,
    platform: row.platform,
    token: row.token,
    appVersion: row.app_version,
    lastSeen: row.last_seen,
  };

/** Enregistre (ou reprend à un autre compte) le téléphone de cet utilisateur. */
exports.save = async (userId, { deviceId, platform, token, appVersion }) => {
  // Même jeton sous un autre identifiant de téléphone : app réinstallée.
  const { error: eOld } = await supabase.from(TABLE).delete().eq('token', token).neq('device_id', deviceId);
  if (eOld) throw eOld;

  const { error } = await supabase.from(TABLE).upsert(
    {
      device_id: deviceId,
      user_id: userId,
      platform,
      token,
      app_version: appVersion || null,
      last_seen: new Date().toISOString(),
    },
    { onConflict: 'device_id' }
  );
  if (error) throw error;
};

/** Téléphones de l'utilisateur, le plus récemment vu d'abord. */
exports.getByUser = async userId => {
  const { data, error } = await supabase.from(TABLE).select('*').eq('user_id', userId).order('last_seen', { ascending: false });
  if (error) throw error;
  return (data || []).map(fromRow);
};

/** Retire le téléphone de CE compte (déconnexion) : jamais celui d'un autre. */
exports.remove = async (userId, deviceId) => {
  const { error } = await supabase.from(TABLE).delete().eq('user_id', userId).eq('device_id', deviceId);
  if (error) throw error;
};

/** Jetons refusés par Apple ou Google (app désinstallée). */
exports.removeByTokens = async tokens => {
  if (!tokens || tokens.length === 0) return;
  const { error } = await supabase.from(TABLE).delete().in('token', tokens);
  if (error) throw error;
};
