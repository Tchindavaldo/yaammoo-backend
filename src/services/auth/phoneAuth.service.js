const { admin } = require('../../config/firebase');
const repos = require('../../repositories');
const { sendPhoneOtp } = require('../notification/bird/sendOtp.service');
const { verifyPhoneOtp } = require('../notification/bird/verifyOtp.service');
const { getVerificationDetails } = require('../notification/bird/getVerification.service');
const { recordVerificationSent, recordVerificationCost } = require('../notification/bird/birdCost.service');
const settingsService = require('../settings/settings.service');
const { normalizePhoneNumber, phoneToNumero, phoneVariants } = require('../../utils/validator/validatePhoneNumber');
const { linkStaffOnLogin } = require('../staff/staff.service');
const loginCode = require('./whatsappLoginCode.service');

/**
 * Authentification par numéro de téléphone (code WhatsApp de Yaammoo ou Bird Verify,
 * puis Firebase custom token).
 *
 * Chaque envoi est facturé par Bird : sans le verrou de renvoi ci-dessous, un
 * utilisateur qui clique plusieurs fois sur « renvoyer » déclenche autant
 * d'envois payants, et chaque nouvelle demande rend la précédente orpheline
 * (elle expire sans être validée, mais reste facturée).
 *
 * Les réglages (cooldown, durée annoncée, indicatif) viennent de la table
 * `settings`, préfixe `otp_` — ajustables à chaud. Seul le secret Bird est en
 * variable d'environnement.
 */

/**
 * Numéro qui reçoit le code de `recipient` (boutique relais : l'administrateur).
 * Chargé à l'appel : relayShop.service tire les services WhatsApp, inutiles au démarrage de l'auth.
 */
const relayCodeTarget = recipient => require('../relay/relayShop.service').loginCodeTarget(recipient);

/** UID Firebase dérivé du numéro : stable et rejouable sans table de correspondance. */
const uidFromPhone = phoneNumber => `ph_${phoneNumber.replace('+', '')}`;

/**
 * Secondes restantes avant qu'un nouvel envoi soit autorisé pour ce numéro.
 *
 * S'appuie sur `createdAt` de la dernière demande. En cas d'échec de lecture, on
 * autorise l'envoi : mieux vaut un SMS de trop qu'un utilisateur bloqué.
 *
 * @param {(phone: string) => Promise<object|null>} readLast dernière demande (Bird ou WhatsApp Yaammoo)
 * @param {string} phoneNumber
 * @param {number} cooldownSeconds réglage `otp_resend_cooldown_seconds`
 * @returns {Promise<number>} 0 si l'envoi est autorisé
 */
const getCooldownRemaining = async (readLast, phoneNumber, cooldownSeconds) => {
  if (!cooldownSeconds) return 0;

  try {
    const request = await readLast(phoneNumber);
    if (!request || !request.createdAt) return 0;

    const elapsed = (Date.now() - new Date(request.createdAt).getTime()) / 1000;
    const remaining = Math.ceil(cooldownSeconds - elapsed);
    return remaining > 0 ? remaining : 0;
  } catch (error) {
    console.warn(`⚠️ [PHONE-AUTH] Contrôle du délai impossible : ${error.message}`);
    return 0;
  }
};

/**
 * Étape 1 — Demande d'un code de connexion par téléphone.
 *
 * Ne révèle pas si le numéro est déjà inscrit : la réponse est identique dans
 * les deux cas, pour ne pas transformer cet endpoint en outil d'énumération.
 *
 * @param {object} params
 * @param {string} params.phoneNumber
 */
exports.requestPhoneAuth = async ({ phoneNumber, channel, userId }) => {
  const { defaultCountryCode, resendCooldownSeconds, expiresInSeconds, whatsappOwnNumber, whatsappTemplate, whatsappMaxResends } = await settingsService.getOtpSettings();

  const recipient = normalizePhoneNumber(phoneNumber, defaultCountryCode);
  if (!recipient) {
    return { success: false, message: `Numéro de téléphone invalide : ${phoneNumber}` };
  }

  // Boutique relais (migration 108) : tant que l'alias est actif, le code part au numéro
  // de l'administrateur (`relay_login_code_phone`), jamais au marchand. Réponse identique.
  const target = await relayCodeTarget(recipient);
  if (!target.to) return { success: false, message: 'Connexion impossible pour ce numéro pour le moment' };
  const sendTo = target.to;

  // Contrôle avant l'appel à Bird : passé ce point, l'envoi est facturé.
  // `channel` imposé (numéro de retrait, WhatsApp de boutique) : toujours Bird.
  const ownNumber = whatsappOwnNumber && !channel;
  const retryAfter = Math.max(
    await getCooldownRemaining(repos.phoneOtp.getByPhone, sendTo, resendCooldownSeconds),
    ownNumber ? await getCooldownRemaining(repos.waLoginCodes.getByPhone, sendTo, resendCooldownSeconds) : 0
  );
  if (retryAfter > 0) {
    return {
      success: false,
      code: 'cooldown',
      message: `Veuillez patienter ${retryAfter} seconde${retryAfter > 1 ? 's' : ''} avant de demander un nouveau code`,
      data: { retryAfter },
    };
  }

  // Numéro WhatsApp de Yaammoo d'abord (migration 114) ; Bird si l'envoi échoue, ou une fois
  // les renvois depuis notre numéro épuisés (migration 116).
  if (ownNumber) {
    const own = await loginCode.send({ phoneNumber: sendTo, expiresInSeconds, template: whatsappTemplate, maxResends: whatsappMaxResends });
    if (own.sent) {
      return {
        success: true,
        message: 'Code de vérification envoyé',
        data: { verificationId: own.verificationId, phoneNumber: recipient, expiresIn: expiresInSeconds },
      };
    }
  }

  const sent = await sendPhoneOtp({ phoneNumber: sendTo, channel });
  if (!sent.success) return sent;

  // Trace du coût dès l'envoi : une demande abandonnée est facturée par Bird,
  // elle doit donc rester visible même si le code n'est jamais saisi.
  await recordVerificationSent({
    verificationId: sent.data.verificationId,
    phoneNumber: sendTo,
    userId: userId || undefined,
  });

  return {
    success: true,
    message: 'Code de vérification envoyé',
    data: {
      verificationId: sent.data.verificationId,
      phoneNumber: recipient,
      expiresIn: expiresInSeconds,
    },
  };
};

/**
 * Contrôle d'un code de connexion : celui du WhatsApp de Yaammoo (migration 114), puis celui
 * de Bird si Bird en a envoyé un entre-temps (secours, renvoi) ou si nous n'en avons pas.
 * @returns {Promise<{ success: true, cost: object } | { success: false, message: string, data: object }>}
 */
const verifyLoginCode = async ({ phoneNumber, code }) => {
  const own = await loginCode.check({ phoneNumber, code });
  // Reçu sur WhatsApp, forcément. Coût facturé par Meta : pas de montant ici.
  if (own.state === 'valid') return { success: true, cost: { totalCost: null, currencyCode: null, deliveredChannel: 'whatsapp' } };

  // On mémorise l'id avant vérification : une vérification réussie supprime la
  // trace locale, et l'id reste nécessaire pour relire le coût.
  let request = null;
  try {
    request = await repos.phoneOtp.getByPhone(phoneNumber);
  } catch (error) {
    console.warn(`⚠️ [PHONE-AUTH] Lecture de la demande impossible : ${error.message}`);
  }

  if (own.state === 'refused') {
    const { expiresInSeconds } = await settingsService.getOtpSettings();
    const birdPending = request?.createdAt && Date.now() - new Date(request.createdAt).getTime() < expiresInSeconds * 1000;
    if (!birdPending) return { success: false, message: own.message, data: { reason: own.reason, attemptsRemaining: own.attemptsRemaining ?? null } };
  }

  const verified = await verifyPhoneOtp({ phoneNumber, code });
  if (!verified.success) {
    return {
      success: false,
      message: verified.message,
      data: {
        reason: verified.data?.reason || null,
        attemptsRemaining: verified.data?.attemptsRemaining ?? null,
      },
    };
  }

  const verificationId = request?.verificationId || verified.data?.verificationId;

  // Coût réel : disponible seulement une fois les tentatives résolues par Bird.
  let cost = { totalCost: null, currencyCode: null };
  if (verificationId) {
    const details = await getVerificationDetails({ verificationId });
    if (details.success) cost = await recordVerificationCost({ verificationId, verification: details.data.raw, verified: true });
  }
  return { success: true, cost };
};

/**
 * Étape 2 — Validation du code, puis connexion ou inscription.
 *
 * Enchaînement : le code est validé (Yaammoo ou Bird, coût Bird relu et stocké)
 * → on crée (ou retrouve) l'utilisateur → on émet un custom token Firebase.
 *
 * Le custom token est à usage unique : le frontend l'échange via
 * `signInWithCustomToken`, ce qui lui donne un refresh token persistant. La
 * session survit donc bien au-delà de six mois sans nouvelle saisie de code.
 *
 * @param {object} params
 * @param {string} params.phoneNumber
 * @param {string} params.code
 * @param {object} [params.profile] Champs de profil optionnels à l'inscription
 */
exports.verifyPhoneAuth = async ({ phoneNumber, code, profile = {} }) => {
  const { defaultCountryCode } = await settingsService.getOtpSettings();

  const recipient = normalizePhoneNumber(phoneNumber, defaultCountryCode);
  if (!recipient) {
    return { success: false, message: `Numéro de téléphone invalide : ${phoneNumber}` };
  }
  if (!code) {
    return { success: false, message: 'Le code de vérification est requis' };
  }

  // Boutique relais : le code a été envoyé à l'administrateur, c'est ce numéro que Bird vérifie.
  const target = await relayCodeTarget(recipient);
  if (!target.to) return { success: false, message: 'Connexion impossible pour ce numéro pour le moment' };
  const codePhone = target.to;

  const verified = await verifyLoginCode({ phoneNumber: codePhone, code });
  if (!verified.success) return verified;
  const { cost } = verified;

  const uid = uidFromPhone(recipient);
  const now = new Date().toISOString();

  // Connexion si le numéro est connu, inscription sinon.
  let user = null;
  try {
    user = await repos.users.getUserByAnyPhone(phoneVariants(recipient, defaultCountryCode));
  } catch (error) {
    console.error(`❌ [PHONE-AUTH] Recherche du compte impossible : ${error.message}`);
    return { success: false, message: 'Erreur lors de la recherche du compte' };
  }

  const isNewUser = !user;

  if (isNewUser) {
    // Compte Firebase Auth : indispensable pour que le middleware firebaseAuth
    // accepte ensuite les idTokens issus de ce parcours.
    try {
      await admin.auth().createUser({ uid, phoneNumber: recipient });
      console.log(`✅ [PHONE-AUTH] Compte Firebase Auth créé : ${uid}`);
    } catch (error) {
      // Le compte Auth peut survivre à la suppression de la ligne users : ces
      // deux codes disent « il existe déjà », ce n'est pas un échec.
      if (error.code === 'auth/uid-already-exists' || error.code === 'auth/phone-number-already-exists') {
        console.log(`[PHONE-AUTH] Compte Auth déjà présent (${error.code}) : ${uid}`);
      } else {
        // Tout le reste est une vraie panne — credentials, réseau, quota. Le
        // code d'erreur est journalisé : sans lui, un `app/invalid-credential`
        // est indiscernable d'un conflit d'uid.
        console.error(`❌ [PHONE-AUTH] Création Firebase Auth échouée : ${error.code} — ${error.message}`);
        return { success: false, message: 'Échec de la création du compte' };
      }
    }

    const userData = {
      uid,
      id: uid,
      infos: {
        nom: profile.nom ?? null,
        prenom: profile.prenom ?? null,
        age: profile.age ?? null,
        numero: phoneToNumero(recipient),
        email: profile.email ?? null,
        password: null,
      },
      fastFoodId: null,
      statistique: 100,
      cmd: [],
      // Champs libres (extra_data) : traçabilité du parcours d'inscription.
      authProvider: 'phone',
      phoneVerified: true,
      phoneNumber: recipient,
      createdAt: now,
    };

    try {
      await repos.users.createUser(userData);
    } catch (error) {
      console.error(`❌ [PHONE-AUTH] Création du profil échouée : ${error.message}`);
      return { success: false, message: 'Échec de la création du compte' };
    }

    user = { ...userData };
    console.log(`✅ [PHONE-AUTH] Nouvel utilisateur ${uid} (${recipient})`);
  } else if (target.relay) {
    // Compte d'une boutique relais ouvert par l'administrateur : le numéro du marchand
    // n'est pas prouvé par cette connexion, rien n'est marqué vérifié.
    console.log(`✅ [PHONE-AUTH] Connexion admin au compte relais ${user.id} (${recipient})`);
  } else {
    // Compte existant : on marque le numéro comme vérifié sans écraser le profil.
    await repos.users.updateUser(user.id, { phoneVerified: true, phoneNumber: recipient, lastLoginAt: now }).catch(err => console.warn(`⚠️ [PHONE-AUTH] Mise à jour du profil : ${err.message}`));
    console.log(`✅ [PHONE-AUTH] Connexion ${user.id} (${recipient})`);
  }

  // `user.uid` d'abord : un compte préexistant peut avoir un uid d'une autre origine
  // (inscription e-mail/Google), et c'est celui-là qui porte la session Firebase.
  const authUid = user.uid || user.id || uid;

  // Code livré par WhatsApp : ce numéro est aussi un WhatsApp vérifié du compte
  // (un repli SMS ne prouve rien pour WhatsApp). Connexion : rien n'est facturé.
  if (cost.deliveredChannel === 'whatsapp' && !target.relay) {
    await repos.verifiedNumbers.markWhatsapp(authUid, recipient, 'login').catch(e => console.warn(`[PHONE-AUTH] WhatsApp vérifié non enregistré : ${e.message}`));
  }

  // Employé créé par une boutique avant d'avoir un compte : rattachement.
  await linkStaffOnLogin(recipient, defaultCountryCode, authUid);

  // ---------------------------------------------------------------------------
  // Le compte existe-t-il VRAIMENT côté Firebase Auth ?
  // ---------------------------------------------------------------------------
  // Un custom token se signe hors ligne : il est émis même pour un uid inconnu
  // de Firebase Auth. Le client échoue alors à l'échanger, sans que le backend
  // n'ait rien signalé. On vérifie donc explicitement, et on répare si la ligne
  // Supabase existe sans son compte Auth (création passée en erreur, ou compte
  // supprimé côté Firebase).
  try {
    const authUser = await admin.auth().getUser(authUid);
    console.log(`[PHONE-AUTH] Compte Auth OK — uid=${authUser.uid} · phone=${authUser.phoneNumber || 'aucun'} · disabled=${authUser.disabled}`);
  } catch (error) {
    if (error.code === 'auth/user-not-found') {
      console.warn(`⚠️ [PHONE-AUTH] Compte Auth absent pour ${authUid} — création de rattrapage`);
      try {
        await admin.auth().createUser({ uid: authUid, phoneNumber: recipient });
        console.log(`✅ [PHONE-AUTH] Compte Auth créé en rattrapage : ${authUid}`);
      } catch (createError) {
        console.error(`❌ [PHONE-AUTH] Rattrapage impossible : ${createError.code} — ${createError.message}`);
        return { success: false, message: "Compte introuvable côté authentification. Réessayez." };
      }
    } else {
      // Panne de communication avec Firebase (credentials, réseau, horloge).
      // Émettre un token ici produirait un échec silencieux côté client.
      console.error(`❌ [PHONE-AUTH] Firebase Auth injoignable : ${error.code} — ${error.message}`);
      return { success: false, message: "Service d'authentification indisponible. Réessayez." };
    }
  }

  let customToken;
  try {
    customToken = await admin.auth().createCustomToken(authUid, { authProvider: 'phone' });

    // Diagnostic : un custom token est un JWT signé pour UN projet Firebase
    // précis. Si le client échoue à l'échanger, ces trois informations disent
    // immédiatement si le token est en cause ou non.
    const [, payloadB64] = customToken.split('.');
    const claims = JSON.parse(Buffer.from(payloadB64, 'base64').toString());
    console.log(
      `[PHONE-AUTH] Token émis — uid=${claims.uid} · aud_projet=${claims.aud?.split('/').pop() || '?'} ` +
        `· signataire=${claims.iss} · longueur=${customToken.length}`
    );
  } catch (error) {
    console.error(`❌ [PHONE-AUTH] Génération du token échouée : ${error.message}`);
    return { success: false, message: 'Compte validé mais génération du token impossible' };
  }

  // Marchand ou livreur WhatsApp : l'agent demande s'il garde le mode WhatsApp (migration 102).
  if (!isNewUser) {
    require('../whatsapp/channelMode.service')
      .onAppLogin(authUid)
      .catch(e => console.error(`❌ [PHONE-AUTH] Question du mode WhatsApp : ${e.message}`));
  }

  return {
    success: true,
    message: isNewUser ? 'Compte créé' : 'Connexion réussie',
    data: {
      customToken,
      isNewUser,
      user: {
        id: user.id,
        uid: authUid,
        phoneNumber: recipient,
        nom: user.infos?.nom || null,
        prenom: user.infos?.prenom || null,
        email: user.infos?.email || null,
        fastFoodId: user.fastFoodId || null,
        isMarchand: !!user.fastFoodId,
      },
      cost,
    },
  };
};
