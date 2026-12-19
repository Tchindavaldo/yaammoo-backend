// Accueil WhatsApp d'une boutique : un salut (« bonjour », « menu ») reçoit « Bonjour <boutique> »
// avec ses commandes du jour par statut, sans passer par le modèle. Utilisé par
// ai/merchantAgent.service.js. Doc : architecture/whatsapp-ai.md.
const repos = require('../../../repositories');
const { sendText } = require('../merchantChannel');

const DAY = [
  ['pending', 'en attente de votre réponse'],
  ['processing', 'en préparation'],
  ['finished', 'prêtes'],
  ['delivering', 'en livraison'],
  ['delivered', 'livrées'],
];
const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;
// Début du jour à Douala (UTC+1, sans heure d'été), en ISO UTC.
const startOfDay = () => {
  const local = new Date(Date.now() + 3600e3);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - 3600e3).toISOString();
};

/** Accueil de la boutique `shops` (même numéro) : commandes du jour par statut. */
exports.sendShopHome = async (phone, shops) => {
  const { orders } = await repos.orders.searchForAgent({ fastFoodIds: shops.map(s => s.id), status: DAY.map(d => d[0]), createdAfter: startOfDay() });
  const lines = DAY.map(([status, label]) => [orders.filter(o => o.status === status).length, label]).filter(([n]) => n > 0).map(([n, label]) => `- ${plural(n, 'commande', 'commandes')} ${label}`);
  const body = [`Bonjour ${shops.map(s => s.name).join(' et ')},`, '', lines.length ? `Voici vos commandes du jour :\n${lines.join('\n')}` : "Aucune commande aujourd'hui pour le moment.", '', 'Dites-moi ce dont vous avez besoin : vos commandes, le menu du jour, vos plats ou vos livreurs.'].join('\n');
  return sendText(phone, body);
};
