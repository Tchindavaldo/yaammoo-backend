// Accueil WhatsApp du super-administrateur : un salut (« yo », « bonjour ») reçoit « Bonjour <prénom>,
// super administrateur » avec les compteurs (alertes, commandes en cours, messages du support
// regroupés par compte) et 3 boutons ; chaque bouton répond par une liste, sans passer par le modèle.
// Utilisé par admin/adminAgent.service.js. Doc : architecture/whatsapp-ai.md.
const repos = require('../../../repositories');
const { onButton } = require('../webhookEvents.service');
const { send, sendText } = require('../merchantChannel');
const { alertText } = require('./adminAlerts.service');

const IN_PROGRESS = ['pending', 'processing', 'finished', 'delivering'];
const STATUS_LABEL = { pending: 'en attente', processing: 'en préparation', finished: 'prêtes', delivering: 'en livraison' };
const cut = (s, n) => (String(s || '').length > n ? `${String(s).slice(0, n - 1)}…` : String(s || ''));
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

/** Accueil : texte + boutons Alertes / Commandes / Support. */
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
  return send({ to: phone, type: 'interactive', interactive: { kind: 'buttons', body, buttons: [{ id: 'home:adm_alerts', title: 'Alertes' }, { id: 'home:adm_orders', title: 'Commandes' }, { id: 'home:adm_support', title: 'Support' }] } }, 'Accueil admin');
};

const guard = async (event, fn) => {
  if (!(await require('./adminAlerts.service').isAdminPhone(event.from))) return console.warn(`⚠️ [ADMIN] bouton d'accueil depuis ${event.from} : pas un administrateur`);
  return fn(event.from);
};

const showAlerts = async to => {
  const alerts = await repos.waAdminAlerts.listOpen(5);
  if (!alerts.length) return sendText(to, 'Aucune alerte ouverte.');
  for (const a of alerts) await sendText(to, alertText(a));
};

const showOrders = async to => {
  const counts = await ordersByStatus();
  const lines = IN_PROGRESS.map(s => `- ${plural(counts[s], 'commande', 'commandes')} ${STATUS_LABEL[s]}`);
  return sendText(to, `Commandes en cours :\n${lines.join('\n')}\n\nDonnez-moi un n° de commande pour son détail.`);
};

const showSupport = async to => {
  const threads = await waitingThreads();
  if (!threads.length) return sendText(to, 'Aucun message du support en attente.');
  const lines = byAccount(threads).map(([nom, n]) => `- ${plural(n, 'message', 'messages')} de « ${nom} »`);
  const last = threads.slice(0, 5).map(t => `• ${t.client?.nom || 'Utilisateur'} : ${cut(t.lastMessage, 80)}`);
  return sendText(to, `Support en attente :\n${lines.join('\n')}\n\nDerniers :\n${last.join('\n')}\n\nDites-moi quoi répondre.`);
};

exports.registerAdminHome = () => {
  onButton('adm_alerts', ({ event }) => guard(event, showAlerts));
  onButton('adm_orders', ({ event }) => guard(event, showOrders));
  onButton('adm_support', ({ event }) => guard(event, showSupport));
};
