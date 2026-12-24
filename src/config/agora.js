// ============================================================================
// Configuration d'Agora (https://www.agora.io) : la voix des appels livreur <-> client
// ============================================================================
// Ce fichier ne porte QUE les identifiants du projet Agora (console Agora > projet) :
//   AGORA_APP_ID           identifiant du projet, envoyé aux téléphones
//   AGORA_APP_CERTIFICATE  SECRET : signe les jetons d'appel, ne quitte jamais le serveur
// Les réglages (sonnerie, durée max, interrupteur) vivent dans `settings_app`
// (migration 111). Voir architecture/calls.md.
// ============================================================================

const AGORA_APP_ID = process.env.AGORA_APP_ID;
const AGORA_APP_CERTIFICATE = process.env.AGORA_APP_CERTIFICATE;

// Les deux sont des chaînes de 32 caractères hexadécimaux. Le constructeur de jetons
// d'Agora renvoie une chaîne VIDE, sans erreur, sur un identifiant mal formé.
const AGORA_ID_FORMAT = /^[0-9a-f]{32}$/i;

/** Appels possibles sur ce serveur ? Sans configuration, `POST /call` répond 503. */
const isAgoraConfigured = () => AGORA_ID_FORMAT.test(AGORA_APP_ID || '') && AGORA_ID_FORMAT.test(AGORA_APP_CERTIFICATE || '');

module.exports = { AGORA_APP_ID, AGORA_APP_CERTIFICATE, isAgoraConfigured };
