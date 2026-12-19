// Accueil WhatsApp du super-administrateur : un salut (« yo », « bonjour ») reçoit « Bonjour <prénom>,
// super administrateur » avec les compteurs (alertes, commandes en cours, messages du support
// regroupés par compte), en texte simple, sans passer par le modèle.
// Utilisé par admin/adminAgent.service.js. Doc : architecture/whatsapp-ai.md.
const repos = require('../../../repositories');
const { sendText } = require('../merchantChannel');

const IN_PROGRESS = ['pending', 'processing', 'finished', 'delivering'];
const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;

/** Fils support qui attendent une réponse. */
const waitingThreads = async () => (await repos.supportThreads.getPlatformThreads()).filter(t => (t.supportUnreadCount || 0) > 0);

/** « 3 de « review Tester », 2 de Marie » : nombre de messages en attente par compte. */
const byAccount = threads => {
  const count = new Map();
  for (const t of threads) count.set(t.client?.nom || 'un utilisateur', (count.get(t.client?.nom || 'un utilisateur') || 0) + (t.supportUnreadCount || 1));
  return [...count.entries()].sort((a, b) => b[1] - a[1]);
};

const ordersByStatus = async () => {
  const counts = {};
  for (const status of IN_PROGRESS) counts[status] = (await repos.orders.query({ status })).length;
  return counts;
};

/** Accueil : texte avec les compteurs. */
exports.sendHome = async phone => {
  const [alerts, threads, counts, user] = await Promise.all([repos.waAdminAlerts.listOpen(50), waitingThreads(), ordersByStatus(), repos.users.getUserByPhone(phone).catch(() => null)]);
  const orders = Object.values(counts).reduce((a, b) => a + b, 0);
  const messages = threads.reduce((n, t) => n + (t.supportUnreadCount || 1), 0);
  const accounts = byAccount(threads).slice(0, 3).map(([nom, n]) => `${n} de « ${nom} »`);
  const hello = `Bonjour${user?.prenom ? ` ${user.prenom}` : ''}, super administrateur.`;
  const body = [
    hello,
    '',
    `- ${plural(alerts.length, 'alerte ouverte', 'alertes ouvertes')}`,
    `- ${plural(orders, 'commande en cours', 'commandes en cours')}`,
    `- ${plural(messages, 'message support en attente', 'messages support en attente')}${accounts.length ? ` (${accounts.join(', ')})` : ''}`,
  ].join('\n');
  await repos.waAdminAway.remove(phone); // il est revenu : plus de récap de retour à faire
  return sendText(phone, body);
};
