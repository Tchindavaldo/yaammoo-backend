// Messages déjà montrés au modèle, par numéro (en mémoire). Deux cas vécus le 28/12/2026 avec
// des photos envoyées d'affilée : l'agent repassait une 2e fois sur des messages déjà traités
// (et finissait en « Je n'ai pas pu traiter votre message »), et ne voyait pas les photos
// arrivées pendant qu'il répondait. Utilisé par merchantAgent.service et admin/adminAgent.service.
// Doc : architecture/whatsapp-ai.md.

const SETTLE_MS = 3000; // attente après une photo : les suivantes arrivent en 1 à 2 s
const KEEP_MS = 10 * 60e3;
// Contenu pas encore lisible (« [image] » sans adresse, vidéo, vocal à confirmer) : jamais marqué lu.
const UNREADY_RE = /\[(image|video|document|audio|voice|vocal à confirmer|vocal non compris)\]/i;

const byPhone = new Map(); // numéro -> { ids, floor, at }

const time = h => new Date(h.createdAt).getTime();
const fresh = phone => {
  const e = byPhone.get(phone);
  return e && Date.now() - e.at < KEEP_MS ? e : null;
};
const afterLastOut = history => history.slice(history.map(h => h.direction).lastIndexOf('out') + 1);

/** Photo reçue : court délai, pour lire ensemble celles envoyées d'affilée. */
exports.settle = event => (event.type === 'image' && !event.handedOff ? new Promise(r => setTimeout(r, SETTLE_MS)) : Promise.resolve());

/** Ce message était dans l'historique du passage précédent : il a déjà eu sa réponse. */
exports.answered = event => !event.handedOff && !!fresh(event.from)?.ids.has(event.messageId);

/** Messages reçus pendant le passage précédent : rangés AVANT sa réponse, jamais montrés. */
exports.lateRows = (phone, history) => {
  const e = fresh(phone);
  if (!e) return [];
  const before = history.slice(0, history.length - afterLastOut(history).length);
  return before.filter(h => h.direction === 'in' && h.messageId && !e.ids.has(h.messageId) && time(h) >= e.floor);
};

/** Marque comme montrés les messages reçus de cet historique. */
exports.mark = (phone, history) => {
  for (const [p, e] of byPhone) if (Date.now() - e.at >= KEEP_MS) byPhone.delete(p);
  const ids = new Set(byPhone.get(phone)?.ids);
  const isUnready = h => UNREADY_RE.test(h.body || '');
  for (const h of history) if (h.direction === 'in' && h.messageId && !isUnready(h)) ids.add(h.messageId);
  // Limite basse des retardataires : le premier message encore illisible, sinon le dernier lu.
  const from = afterLastOut(history).find(isUnready) || history[history.length - 1];
  byPhone.set(phone, { ids, floor: from ? time(from) : Date.now(), at: Date.now() });
};

/** Messages auxquels ce passage répond : les retardataires, puis ceux d'après la dernière réponse. */
exports.newRows = (history, late) => [...late, ...afterLastOut(history)];

/** Rappelle au modèle les messages arrivés pendant sa réponse précédente. */
exports.withLate = (messages, late) => {
  if (!late.length) return messages;
  const text = `(arrivés pendant ta réponse précédente, PAS encore traités)\n${late.map(h => h.body).join('\n')}`;
  const last = messages[messages.length - 1];
  if (last?.role === 'user') last.content = `${text}\n${last.content}`;
  else messages.push({ role: 'user', content: text });
  return messages;
};
