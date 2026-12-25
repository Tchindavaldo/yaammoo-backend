// ============================================================================
// whatsappLoginCode — code de connexion envoyé depuis le numéro WhatsApp de Yaammoo
// ============================================================================
// Utilisé par phoneAuth.service (connexion seulement ; la vérification d'un numéro de
// retrait ou de boutique reste chez Bird). Actif quand `otp_whatsapp_own_number` vaut true.
//   - send  : génère le code, l'envoie par le module WhatsApp (modèle `otp_whatsapp_template`).
//             Le numéro expéditeur est celui de la clé WHATSAPP_API_KEY de ce backend.
//   - check : compare la saisie à l'empreinte gardée.
//   - échec : envoi refusé tout de suite -> l'appelant passe par Bird ; refusé plus tard par
//             Meta (numéro sans WhatsApp…) -> registerLoginCodeFlow relance par Bird.
// `send` et `check` ne lèvent jamais : une panne ici ramène toujours au parcours Bird.
// Doc : architecture/auth-phone.md (« Numéro WhatsApp de Yaammoo »).
// ============================================================================
const crypto = require('crypto');
const repos = require('../../repositories');
const wa = require('../whatsapp/whatsappModule.client');
const { onSendFailed } = require('../whatsapp/webhookEvents.service');
const { sendPhoneOtp } = require('../notification/bird/sendOtp.service');
const { recordVerificationSent } = require('../notification/bird/birdCost.service');
const { deliveryCodeSecret } = require('../../config/deliveryCode');

/**
 * Modèle Meta par défaut (catégorie AUTHENTICATION), soumis par scripts/submit-login-code-template.js.
 * Le réglage `otp_whatsapp_template` peut en désigner un autre, déjà approuvé sur le compte.
 */
exports.TEMPLATE = 'yam_code_connexion';
/** Durée écrite dans ce modèle : le code ne vit jamais plus longtemps, quel que soit le modèle. */
exports.TEMPLATE_MINUTES = 10;

const MAX_ATTEMPTS = 5;
const REFERENCE = 'login_code:';

const NONE = { state: 'none' };
const refused = (reason, message, attemptsRemaining = null) => ({ state: 'refused', reason, message, attemptsRemaining });

/** Empreinte liée à l'envoi et au numéro : inutilisable pour un autre numéro ou un autre envoi. */
const hashCode = ({ id, phoneNumber, code }) => crypto.createHmac('sha256', deliveryCodeSecret()).update(`login_code:${id}:${phoneNumber}:${code}`).digest('hex');

/**
 * Envoie un code au numéro (E.164) depuis le WhatsApp de Yaammoo.
 * Un renvoi (code précédent encore valable) repart de notre numéro avec un nouveau code, qui
 * remplace le précédent. `sent: false` = l'appelant envoie par Bird : `maxResends` renvois déjà
 * faits, envoi précédent en échec (numéro sans WhatsApp…), ou envoi refusé maintenant.
 * @returns {Promise<{ sent: boolean, verificationId?: string }>}
 */
exports.send = async ({ phoneNumber, expiresInSeconds, template = exports.TEMPLATE, maxResends = 5 }) => {
  try {
    if (!deliveryCodeSecret()) throw new Error('DELIVERY_CODE_SECRET manquant');
    const previous = await repos.waLoginCodes.getByPhone(phoneNumber);
    const isResend = !!previous && new Date(previous.expiresAt).getTime() > Date.now();
    if (isResend && (previous.status === 'failed' || previous.resends >= maxResends)) return { sent: false };
    const resends = isResend ? previous.resends + 1 : 0;

    const id = crypto.randomUUID();
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const ttl = Math.min(expiresInSeconds, exports.TEMPLATE_MINUTES * 60);
    // Enregistré AVANT l'envoi : un code reçu doit toujours pouvoir être vérifié.
    await repos.waLoginCodes.save({ phoneNumber, id, resends, codeHash: hashCode({ id, phoneNumber, code }), expiresAt: new Date(Date.now() + ttl * 1000).toISOString() });

    const r = await wa.sendMessage({
      to: phoneNumber,
      type: 'template',
      reference: `${REFERENCE}${id}`,
      sensitive: true, // le module n'archive pas le contenu
      template: { name: template, language: 'fr', bodyParams: [code], buttons: [{ urlParam: code }] },
    });
    if (!r.ok) {
      // La ligne reste : après un délai dépassé, le code a pu partir quand même.
      await repos.waLoginCodes.markFailed(id);
      console.warn(`⚠️ [LOGIN-CODE] Envoi WhatsApp Yaammoo refusé (HTTP ${r.status}) : relais par Bird`);
      return { sent: false };
    }
    console.log(`✅ [LOGIN-CODE] Code envoyé à ${phoneNumber} depuis le WhatsApp de Yaammoo (${id})`);
    return { sent: true, verificationId: `wa_${id}` };
  } catch (e) {
    console.error(`❌ [LOGIN-CODE] Envoi impossible, relais par Bird : ${e.message}`);
    return { sent: false };
  }
};

/**
 * Compare une saisie au dernier code envoyé à ce numéro. Un code accepté est consommé.
 * @returns {Promise<{ state: 'valid'|'refused'|'none', reason?: string, message?: string, attemptsRemaining?: number|null }>}
 *   `none` = aucun code en cours de notre côté.
 */
exports.check = async ({ phoneNumber, code }) => {
  try {
    // Deux saisies simultanées : la perdante relit la ligne et compte son propre essai.
    for (let turn = 0; turn < 3; turn += 1) {
      const row = await repos.waLoginCodes.getByPhone(phoneNumber);
      if (!row || new Date(row.expiresAt).getTime() <= Date.now()) return NONE;
      if (row.attempts >= MAX_ATTEMPTS) return refused('max_attempts_reached', 'Trop de tentatives, demandez un nouveau code', 0);
      if (!(await repos.waLoginCodes.takeAttempt(row))) continue;

      const expected = Buffer.from(row.codeHash, 'hex');
      const given = Buffer.from(hashCode({ id: row.id, phoneNumber, code: String(code).trim() }), 'hex');
      const match = expected.length === given.length && crypto.timingSafeEqual(expected, given);
      if (!match) return refused('incorrect_code', 'Code OTP incorrect', MAX_ATTEMPTS - row.attempts - 1);
      if (!(await repos.waLoginCodes.consume(row.id))) return refused('already_verified', 'Ce code a déjà été utilisé');
      return { state: 'valid' };
    }
    return refused('incorrect_code', 'Code OTP incorrect');
  } catch (e) {
    console.warn(`⚠️ [LOGIN-CODE] Contrôle du code impossible, on passe par Bird : ${e.message}`);
    return NONE;
  }
};

/** Meta a refusé l'envoi après coup : le même numéro reçoit un code de Bird, une seule fois. */
async function onFailed(event) {
  if (typeof event.reference !== 'string' || !event.reference.startsWith(REFERENCE)) return false;
  const row = await repos.waLoginCodes.markFailed(event.reference.slice(REFERENCE.length));
  if (!row || new Date(row.expiresAt).getTime() <= Date.now()) return true;
  const sent = await sendPhoneOtp({ phoneNumber: row.phoneNumber });
  if (sent.success) await recordVerificationSent({ verificationId: sent.data.verificationId, phoneNumber: row.phoneNumber });
  return true;
}

/** Abonne le relais par Bird aux échecs d'envoi (appelé au démarrage, src/app.js). */
exports.registerLoginCodeFlow = () => onSendFailed(onFailed);
