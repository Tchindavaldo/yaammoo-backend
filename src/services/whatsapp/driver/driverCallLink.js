// Lien d'un message WhatsApp qui ouvre l'app du livreur sur la page d'appel du client.
// Rien ne part tout seul : la page attend le bouton « Appeler ». Adresse d'une boutique,
// déjà associée à l'app : sans l'app, elle ouvre simplement la boutique sur le site.
// Doc : architecture/calls.md (« Lien WhatsApp »).
const repos = require('../../../repositories');
const { getCallSettings } = require('../../call/callSettings.service');
const text = require('./driverMessages');

const SITE = process.env.APP_LINK_URL;

/** Le livreur a l'app, connectée, avec les appels ; et les appels sont activés. */
const canCall = async driverId => {
  if (!SITE || !driverId) return false;
  const { enabled } = await getCallSettings();
  return enabled && (await repos.callDevices.getByUser(driverId)).length > 0;
};

/**
 * Lignes « Appeler le client » des commandes parties avec ce livreur. Vide si son
 * téléphone ne peut pas appeler ; le numéro du client reste sur la fiche.
 * @returns {Promise<string[]>}
 */
exports.callLines = async (driverId, orders) => {
  if (!orders.length) return [];
  try {
    if (!(await canCall(driverId))) return [];
  } catch (error) {
    // La fiche passe avant le lien : elle part sans lui.
    console.error("[whatsapp] lien d'appel du livreur :", error.message);
    return [];
  }
  return orders.map(order => text.callLine(order, `${SITE}/shop/${order.fastFoodId}?call=${order.id}`));
};
