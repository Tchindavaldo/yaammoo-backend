// ============================================================================
// WA outreach Repository — Supabase (migration 115)
// Restaurants démarchés par WhatsApp : adresse, avancement, accords datés, STOP.
// Utilisé par services/whatsapp/outreach/ et merchantChannel (numéro d'envoi, STOP).
// ============================================================================
const { supabase } = require('../../config/supabase');

const TABLE = 'wa_outreach_contacts';

// champ JS -> colonne
const COLUMNS = {
  phone: 'phone',
  name: 'name',
  city: 'city',
  area: 'area',
  landmark: 'landmark',
  outlets: 'outlets',
  source: 'source',
  status: 'status',
  mode: 'mode',
  guidance: 'guidance',
  channel: 'channel',
  opening: 'opening',
  firstSentAt: 'first_sent_at',
  sentBy: 'sent_by',
  lastError: 'last_error',
  introducedAt: 'introduced_at',
  locationOkAt: 'location_ok_at',
  pickupOk: 'pickup_ok',
  prepTime: 'prep_time',
  appAskedAt: 'app_asked_at',
  appConsentAt: 'app_consent_at',
  appConsentProof: 'app_consent_proof',
  appPresentedAt: 'app_presented_at',
  mediaAskedAt: 'media_asked_at',
  menuConsentAt: 'menu_consent_at',
  logoConsentAt: 'logo_consent_at',
  mediaConsentProof: 'media_consent_proof',
  stoppedAt: 'stopped_at',
  stopReason: 'stop_reason',
  reportedAt: 'reported_at',
  createdAt: 'created_at',
  updatedAt: 'updated_at',
};

const fromRow = r => (r ? Object.fromEntries(Object.entries(COLUMNS).map(([k, c]) => [k, r[c] ?? null])) : null);
const toRow = d =>
  Object.fromEntries(
    Object.entries(d)
      .filter(([k, v]) => COLUMNS[k] && v !== undefined)
      .map(([k, v]) => [COLUMNS[k], v])
  );

/** Le restaurant démarché de ce numéro E.164, null sinon. */
exports.get = async phone => {
  const { data, error } = await supabase.from(TABLE).select('*').eq('phone', phone).maybeSingle();
  if (error) throw error;
  return fromRow(data);
};

/** Tous les restaurants (500 au plus), dernier mouvement d'abord. */
exports.list = async () => {
  const { data, error } = await supabase.from(TABLE).select('*').order('updated_at', { ascending: false }).limit(500);
  if (error) throw error;
  return (data || []).map(fromRow);
};

/** Inscrit un restaurant ; un numéro déjà inscrit n'est pas modifié. Renvoie true s'il est nouveau. */
exports.add = async contact => {
  const { data, error } = await supabase.from(TABLE).upsert(toRow(contact), { onConflict: 'phone', ignoreDuplicates: true }).select('phone');
  if (error) throw error;
  return (data || []).length > 0;
};

exports.update = async (phone, patch) => {
  const { data, error } = await supabase
    .from(TABLE)
    .update({ ...toRow(patch), updated_at: new Date().toISOString() })
    .eq('phone', phone)
    .select('*')
    .maybeSingle();
  if (error) throw error;
  return fromRow(data);
};

/**
 * Réserve le premier envoi AVANT d'écrire : seulement un restaurant jamais contacté (ou dont
 * l'envoi a échoué) et non arrêté. Renvoie null si un autre envoi l'a pris.
 */
exports.claimFirstSend = async (phone, { channel, opening, sentBy }) => {
  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from(TABLE)
    .update({ status: 'contacted', channel, opening, sent_by: sentBy, first_sent_at: now, reported_at: now, last_error: null, updated_at: now })
    .eq('phone', phone)
    .in('status', ['to_contact', 'failed'])
    .is('stopped_at', null)
    .select('*')
    .maybeSingle();
  if (error) throw error;
  return fromRow(data);
};

/** Premiers messages partis depuis `sinceIso` (plafond du jour). */
exports.countSentSince = async sinceIso => {
  const { count, error } = await supabase.from(TABLE).select('phone', { count: 'exact', head: true }).gte('first_sent_at', sinceIso);
  if (error) throw error;
  return count || 0;
};
