// Marchands invités côté SUPER AGENT ADMIN : premier message (recruit_invite) et réponses
// (recruit_reply). Rien ne part sans Confirmer (décision du 28/12/2026).
// Fusionné dans adminActions.service.js. Doc : architecture/whatsapp-ai.md.
const repos = require('../../../repositories');
const { sendText } = require('../merchantChannel');
const { windowOpen } = require('./adminAlerts.service');
const { norm } = require('../outreach/outreachTexts');

const text = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/** Marchand invité, par numéro ou par nom. Renvoie { recruit } ou { error }. */
const find = async ref => {
  const { toE164 } = require('./recruit.service');
  const phone = await toE164(ref);
  const byPhone = phone && (await repos.waRecruits.get(phone));
  if (byPhone) return { recruit: byPhone };
  const wanted = norm(ref);
  const all = wanted ? (await repos.waRecruits.list(200)).filter(r => r.name) : [];
  const exact = all.filter(r => norm(r.name) === wanted);
  const found = exact.length ? exact : all.filter(r => norm(r.name).includes(wanted));
  if (found.length === 1) return { recruit: found[0] };
  const names = found
    .slice(0, 8)
    .map(r => `${r.name} ${r.phone}`)
    .join(', ');
  return { error: names ? `Plusieurs marchands : ${names}.` : `Marchand invité « ${ref || '?'} » introuvable (recruit_list).` };
};

/** Pourquoi on ne peut pas lui écrire maintenant, null si c'est possible. */
const blocked = async r => {
  const outreach = await repos.waOutreach.get(r.phone).catch(() => null);
  if (outreach?.stoppedAt) return `${r.name || r.phone} a demandé l'arrêt des messages.`;
  if (!(await windowOpen(r.phone))) return `${r.name || r.phone} n'a pas écrit depuis 24 h : WhatsApp refuse un message libre.`;
  return null;
};

exports.actions = {
  // Premier message à un marchand sans boutique : texte montré, puis Confirmer.
  recruit_invite: {
    check: async p => {
      const c = await require('./recruit.service').checkInvite(p);
      if (c.error) return c;
      const who = c.name ? `${c.name} (${c.phone})` : c.phone;
      return {
        detail: `Message pour ${who} :\n${c.text}`,
        summary: `Envoyer ce premier message à ${who}. Ses réponses vous seront transmises : rien ne repart sans votre validation`,
        params: { phone: c.phone, name: c.name },
      };
    },
    run: async (p, admin) => {
      const r = await require('./recruit.service').invite({ ...p, adminPhone: admin });
      return r.ok ? `Message envoyé à ${r.phone}. Je vous transmets sa réponse avec des propositions : rien ne repart sans votre validation.` : `Non envoyé : ${r.error}`;
    },
  },

  // Réponse à un marchand invité : texte et / ou vidéo d'installation, montrés exactement.
  recruit_reply: {
    check: async p => {
      const { recruit: r, error } = await find(p.marchand || p.phone);
      if (error) return { error };
      const why = await blocked(r);
      if (why) return { error: why };
      const body = text(p.text, 1500);
      const video = p.video ? await repos.waInstallVideos.getActive(String(p.video).trim()) : null;
      if (p.video && !video) return { error: `Vidéo « ${p.video} » introuvable (list_install_videos).` };
      if (!body && !video) return { error: 'text (le message exact) ou video (sa clé) requis.' };
      const who = r.name || r.phone;
      const shown = [body, video && `[Vidéo : ${video.title}]`].filter(Boolean).join('\n');
      const what = body && video ? 'ce message et cette vidéo' : video ? 'cette vidéo' : 'ce message';
      return {
        detail: `Message pour ${who} (${r.phone}) :\n${shown}`,
        summary: `Envoyer ${what} à ${who}`,
        params: { phone: r.phone, ...(body ? { text: body } : {}), ...(video ? { video: video.key } : {}) },
      };
    },
    run: async (p, admin) => {
      const r = await repos.waRecruits.get(p.phone);
      if (!r) return 'Non envoyé : ce marchand est introuvable.';
      const why = await blocked(r);
      if (why) return `Non envoyé : ${why}`;
      if (!r.invitedBy) await repos.waRecruits.upsert({ phone: r.phone, invitedBy: admin });
      const who = r.name || r.phone;
      if (p.text) {
        const sent = await sendText(r.phone, p.text, 'ai');
        if (!sent.ok) return `Échec de l'envoi : ${sent.data?.message || sent.status}`;
      }
      if (p.video) {
        const sent = await require('./recruit.service').sendVideo({ phone: r.phone, key: p.video });
        if (sent.error) return `${p.text ? `Texte envoyé à ${who}, mais pas la vidéo` : 'Vidéo non envoyée'} : ${sent.error}`;
      }
      return `${p.text && p.video ? 'Message et vidéo envoyés' : p.video ? 'Vidéo envoyée' : 'Message envoyé'} à ${who}.`;
    },
  },
};

/** Consignes ajoutées au message système du super agent. */
exports.RULES = `- Recruter un marchand : « contacte <numéro> » / « guide ce marchand » = propose_admin_action recruit_invite { phone, name? } : le premier message lui est montré, rien ne part sans son Confirmer. Quand un marchand invité répond, l'administrateur reçoit son message exact avec des réponses proposées, numérotées ; rien n'est parti. « la 1 », ou un texte corrigé ou dicté = propose_admin_action recruit_reply { marchand (numéro ou nom), text?, video? } : text = le texte EXACT de la proposition, sans les guillemets ; video = la clé indiquée. Mêmes règles que pour un restaurant : jamais « Souhaitez-vous que je l'envoie ? » par écrit, une nouvelle version annule la précédente. recruit_reply seulement pour un marchand invité ; un restaurant du démarchage = outreach_reply (sauf pour lui envoyer une vidéo d'installation).
- Suivi : recruit_list pour l'avancement de tous les marchands invités, recruit_conversation pour ce qu'un marchand a dit (d'accord ? a essayé l'app ?) ; fais-lui toujours le point global quand il le demande, avec aussi les commandes et boutiques (find_shop, find_order) ; list_install_videos pour voir les vidéos en base. Un marchand veut le mode WhatsApp : find_shop sur le nom de sa boutique, vérifie que son numéro WhatsApp est celui du marchand, puis propose shop_whatsapp { fastFoodId, enabled: true }. Aucun lien ni vidéo inventé.`;
