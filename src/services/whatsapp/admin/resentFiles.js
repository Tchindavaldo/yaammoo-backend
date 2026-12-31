// Fichiers d'un restaurant renvoyés à l'administrateur (outil outreach_files) : le compte rendu est
// écrit par le code. Vécu le 31/12/2026 : le vocal était parti, et le modèle répondait « plus
// disponible » ; il renvoyait le vocal quand on demandait le PDF, sans le dire.
// Utilisé par outreachAdmin.js, adminProposalGuard.js, adminAgent.service.js.
// Doc : architecture/whatsapp-outreach.md.
const { resend } = require('../outreach/outreachForward');

exports.TYPES = ['audio', 'image', 'document', 'video'];

/** Outil : renvoie les fichiers et note dans `ctx.resent` ce qui est réellement parti. */
exports.resend = async (ctx, contact, types) => {
  const wanted = (Array.isArray(types) ? types : []).filter(t => exports.TYPES.includes(t));
  ctx.resentIds = ctx.resentIds || new Set();
  const r = await resend(contact, ctx.phone, wanted, ctx.resentIds);
  if (r.error) return r;
  ctx.resent = ctx.resent || new Map();
  const before = ctx.resent.get(contact.phone) || { sent: [], failed: [] };
  const now = { name: contact.name, sent: [...before.sent, ...r.envoyes], failed: r.echecs, older: r.plusAnciens, others: r.autres };
  ctx.resent.set(contact.phone, now);
  return {
    resultat: now.sent.length ? "FAIT : fichiers envoyés, l'administrateur les a déjà reçus." : 'Aucun fichier envoyé.',
    envoyes: now.sent,
    ...(now.failed.length ? { echecs: now.failed } : {}),
    ...(now.others.length ? { autresFichiersNonEnvoyes: now.others, consigne: "S'il en a aussi demandé un, rappelle outreach_files avec son type." } : {}),
  };
};

/** « une photo, une photo, menu.pdf » -> « une photo (2), menu.pdf ». */
const count = names => [...new Set(names)].map(n => [n, names.filter(x => x === n).length]).map(([n, k]) => (k > 1 ? `${n} (${k})` : n)).join(', ');

/** Compte rendu exact du tour ; null si aucun fichier n'a été demandé. */
exports.report = ctx => {
  if (!ctx.resent) return null;
  return [...ctx.resent.values()]
    .map(f =>
      [
        f.sent.length ? `${f.name}, fichiers renvoyés : ${count(f.sent)}.` : `${f.name} : aucun fichier de ce type reçu.`,
        f.failed.length && `Non renvoyés, à redemander dans un instant : ${count(f.failed)}.`,
        f.older > 0 && `${f.older} fichier(s) plus ancien(s) non renvoyé(s).`,
        f.others.length && `J'ai aussi de lui : ${count(f.others)}. Dites-moi si vous le voulez.`,
      ]
        .filter(Boolean)
        .join('\n')
    )
    .join('\n\n');
};

const ABOUT_FILES_RE = /fichier|vocal|audio|pdf|document|photo|image|vid[ée]o|menu|renvo|r[ée]envo|disponible/i;

/** Réponse finale : le compte rendu remplace tout ce que le modèle dit des fichiers ; null = rien à contrôler. */
exports.checkText = (ctx, text) => {
  const report = exports.report(ctx);
  if (!report) return null;
  const rest = text.split(/\n{2,}/).filter(p => !ABOUT_FILES_RE.test(p) && !/souhaitez-vous|voulez-vous|\[\s*boutons?/i.test(p));
  return { text: [report, ...rest].join('\n\n') };
};
