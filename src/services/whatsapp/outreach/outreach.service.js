// ============================================================================
// outreach.service — Démarchage des restaurants par WhatsApp (migration 115)
// ============================================================================
// L'administrateur commande au super agent (admin/outreachAdmin.js) ; l'agent de démarchage
// (outreachAgent.service.js) parle au restaurant. Règles tenues ICI, par le code :
//  - premier message : modèle approuvé, ordre de l'administrateur, plafond par jour, une fois ;
//  - application : présentée seulement après l'accord du restaurant, gardé avec sa preuve ;
//  - menu et logo : accord daté, exigé avant de créer sa boutique relais (admin/adminActions) ;
//  - STOP ou refus : plus aucun message vers ce numéro (merchantChannel.send le contrôle) ;
//  - chaque message du restaurant est rapporté à l'administrateur.
// Doc : architecture/whatsapp-outreach.md.
// ============================================================================
const repos = require('../../../repositories');
const { onSendFailed } = require('../webhookEvents.service');
const { send, sendText, shopsOfPhone } = require('../merchantChannel');
const wa = require('../whatsappModule.client');
const { getOutreachSettings } = require('../../settings/settings.service');
const { isReservedPhone } = require('../reservedPhones');
const { isAdminPhone, windowOpen, alertAdmins } = require('../admin/adminAlerts.service');
const texts = require('./outreachTexts');

const REF = 'outreach_';
const nowIso = () => new Date().toISOString();

/** Début du jour à Douala (UTC+1, sans heure d'été). */
const dayStartIso = () => new Date(Math.floor((Date.now() + 3600e3) / 864e5) * 864e5 - 3600e3).toISOString();

const place = c => [c.area, c.landmark, c.city].filter(Boolean).join(', ');
exports.place = place;
/** Une adresse exploitable = au moins un quartier ou un repère. */
const hasAddress = c => !!(c.area || c.landmark);
exports.hasAddress = hasAddress;
/** État du restaurant donné au modèle (réponse automatique ou réponses proposées). */
exports.stateOf = c => ({
  restaurant: c.name,
  adresseConnue: place(c) || null,
  adresseConfirmeeParLui: !!c.locationOkAt,
  autresPointsDeVente: c.outlets,
  livreurPeutRecuperer: c.pickupOk,
  delaiPreparation: c.prepTime,
  prochaineEtape: texts.nextStep(c),
  accordPresentation: !!c.appConsentAt,
  presentationApplication: c.appPresentedAt ? 'faite' : c.appAskedAt ? 'demandée' : 'pas encore demandée',
  essaieApplication: c.status === 'app',
  accordMenu: !!c.menuConsentAt,
  accordLogo: !!c.logoConsentAt,
  questionMenuLogoPosee: !!c.mediaAskedAt,
  consigneAdministrateur: c.guidance,
});
const label = c => (c.area && !texts.norm(c.name).includes(texts.norm(c.area)) ? `${c.name} (${c.area})` : c.name);

// ── Premier message ─────────────────────────────────────────────────────────

/** Envois encore possibles aujourd'hui. */
const remainingToday = async () => {
  const { dailyCap } = await getOutreachSettings();
  return { dailyCap, remaining: Math.max(0, dailyCap - (await repos.waOutreach.countSentSince(dayStartIso()))) };
};
exports.remainingToday = remainingToday;

/** État d'un modèle chez Meta, sur le numéro du démarchage. */
const templateState = async (name, channel) => {
  const r = await wa.listTemplates({ name }, channel);
  if (!r.ok) return { name, status: null, error: r.data?.message || `HTTP ${r.status}` };
  const t = (r.data?.templates || []).find(x => x.name === name && x.language === 'fr');
  return { name, status: t?.status || 'ABSENT', category: t?.category || null };
};

exports.templateState = templateState;

/** Numéro d'envoi et état des modèles du premier message (question de l'administrateur). */
exports.senderState = async () => {
  const { sender } = await getOutreachSettings();
  const [numero, ...modeles] = await Promise.all([wa.myPhone(sender), ...Object.values(texts.OPENINGS).map(o => templateState(o.template, sender))]);
  return { sender, numero, modeles: modeles.map((m, i) => ({ ...m, texte: Object.values(texts.OPENINGS)[i].text })) };
};

/** Pourquoi ce restaurant ne peut pas recevoir de premier message, null s'il le peut. */
const blocker = async c => {
  if (c.stoppedAt) return 'a demandé STOP';
  if (!['to_contact', 'failed'].includes(c.status)) return 'déjà contacté';
  if (await isReservedPhone(c.phone)) return 'numéro réservé';
  if (await isAdminPhone(c.phone)) return "numéro d'administrateur";
  if ((await shopsOfPhone(c.phone)).length) return 'a déjà une boutique WhatsApp';
  if (await repos.relayShops.getByPhone(c.phone).catch(() => null)) return 'a déjà une boutique relais';
  return null;
};

/**
 * Prépare un envoi, sans rien envoyer : destinataires retenus (dans le plafond), ouverture de
 * chacun, exclus avec leur raison. `ouverture` absente : « retrait » (notre livreur peut-il
 * récupérer sur place, et où), première question du déroulé guidé.
 */
exports.planSend = async ({ phones, cible, quartier, ouverture, max }) => {
  if (ouverture && !texts.OPENINGS[ouverture]) return { error: `ouverture : ${Object.keys(texts.OPENINGS).join(' ou ')}.` };
  const all = await repos.waOutreach.list();
  let wanted;
  if (Array.isArray(phones) && phones.length) {
    wanted = phones.map(p => all.find(c => c.phone === p) || { phone: p, unknown: true });
  } else {
    if (!cible && !quartier) return { error: 'Destinataires manquants : phones, cible ou quartier.' };
    if (cible && !['sans_adresse', 'avec_adresse', 'tous'].includes(cible)) return { error: 'cible : sans_adresse, avec_adresse ou tous.' };
    wanted = all.filter(c => ['to_contact', 'failed'].includes(c.status) && (!cible || cible === 'tous' || (cible === 'avec_adresse') === hasAddress(c)) && (!quartier || texts.norm(c.area).includes(texts.norm(quartier))));
    wanted.reverse(); // liste en base : dernier mouvement d'abord
  }
  const { sender } = await getOutreachSettings();
  const { dailyCap, remaining } = await remainingToday();
  const limit = Math.min(remaining, Number.isInteger(max) && max > 0 ? max : remaining);
  const recipients = [];
  const excluded = [];
  let later = 0;
  for (const c of wanted) {
    const why = c.unknown ? 'pas dans la liste (outreach_add)' : await blocker(c);
    if (why) excluded.push(`${c.name || c.phone} : ${why}`);
    else if (recipients.length >= limit) later += 1;
    else recipients.push({ phone: c.phone, name: label(c), opening: ouverture || texts.DEFAULT_OPENING });
  }
  if (!recipients.length) {
    if (later) return { error: `Plafond du jour atteint (${dailyCap} premiers messages par jour) : ${later} restaurant(s) attendent demain.` };
    return { error: `Aucun restaurant à contacter.${excluded.length ? ` ${excluded.slice(0, 10).join(' ; ')}` : ''}` };
  }
  for (const opening of new Set(recipients.map(r => r.opening))) {
    const { template } = texts.OPENINGS[opening];
    const t = await templateState(template, sender);
    if (t.status !== 'APPROVED') return { error: `Le modèle ${template} (ouverture « ${opening} ») n'est pas utilisable sur le numéro d'envoi : ${t.status || t.error}. Rien n'est envoyé.` };
  }
  return { recipients, excluded, later, dailyCap, remaining };
};

/** Liste complète montrée à l'administrateur AVANT les boutons Confirmer / Annuler. */
exports.planText = plan => {
  const lines = [];
  for (const [opening, o] of Object.entries(texts.OPENINGS)) {
    const list = plan.recipients.filter(r => r.opening === opening);
    if (!list.length) continue;
    lines.push(`Message : « ${o.text} »`, ...list.map((r, i) => `${i + 1}. ${r.name}, ${r.phone}`), '');
  }
  if (plan.excluded.length) lines.push('Écartés :', ...plan.excluded.slice(0, 15).map(e => `- ${e}`), '');
  if (plan.later) lines.push(`${plan.later} autre(s) non pris cette fois (${plan.remaining} envoi(s) encore possible(s) aujourd'hui).`);
  return lines.join('\n').trim();
};

/** Envoie le premier message aux destinataires confirmés, un par un. Renvoie le bilan. */
exports.sendFirst = async (recipients, adminPhone) => {
  const { sender } = await getOutreachSettings();
  const sent = [];
  const skipped = [];
  for (const r of recipients) {
    const c = await repos.waOutreach.get(r.phone);
    const why = c ? await blocker(c) : 'retiré de la liste';
    if (why) {
      skipped.push(`${r.name} : ${why}`);
      continue;
    }
    if (!(await remainingToday()).remaining) {
      skipped.push(`${r.name} : plafond du jour atteint`);
      continue;
    }
    const opening = texts.OPENINGS[r.opening];
    if (!(await repos.waOutreach.claimFirstSend(r.phone, { channel: sender, opening: opening.template, sentBy: adminPhone }))) {
      skipped.push(`${r.name} : déjà pris`);
      continue;
    }
    const res = await send({ to: r.phone, type: 'template', reference: `${REF}${r.phone}`, template: { name: opening.template, language: 'fr', bodyParams: [] } }, 'Démarchage', 'ai');
    if (res.ok) sent.push(r.name);
    else {
      const error = res.data?.message || `HTTP ${res.status}`;
      await repos.waOutreach.update(r.phone, { status: 'failed', lastError: error });
      skipped.push(`${r.name} : envoi refusé (${error})`);
    }
  }
  return [
    `${sent.length} message(s) parti(s)${sent.length ? ` : ${sent.join(', ')}` : ''}.`,
    skipped.length ? `Non envoyés : ${skipped.join(' ; ')}.` : '',
    sent.length ? 'Je vous transmets chaque réponse avec des propositions : rien ne repart sans votre validation.' : '',
  ]
    .filter(Boolean)
    .join('\n');
};

/** Premier message accepté puis non livré par Meta : l'administrateur le sait. */
const onFailed = async event => {
  if (event.reference?.startsWith(SHOP_REF)) {
    const asked = await repos.waOutreach.get(event.reference.slice(SHOP_REF.length));
    if (!asked) return false;
    await tellAdmin(asked, `${label(asked)} n'a pas reçu la demande d'accord pour sa boutique. Meta répond : ${`${event.error?.code || ''} ${event.error?.message || 'erreur inconnue'}`.trim()}.`);
    return true;
  }
  if (!event.reference?.startsWith(REF)) return false;
  const c = await repos.waOutreach.get(event.reference.slice(REF.length));
  if (!c) return false;
  const error = `${event.error?.code || ''} ${event.error?.message || 'erreur inconnue'}`.trim();
  // Un restaurant qui a répondu entre-temps garde son avancement.
  if (c.status === 'contacted') await repos.waOutreach.update(c.phone, { status: 'failed', lastError: error });
  await tellAdmin(c, `${label(c)} n'a pas reçu le premier message. Meta répond : ${error}.`);
  return true;
};
exports.registerFailedFlow = () => onSendFailed(onFailed);

// ── Compte rendu ────────────────────────────────────────────────────────────

const MAX_TEXT = 3900; // 4096 caractères au plus par message WhatsApp
/** Texte long en plusieurs messages, coupé à une fin de ligne si possible : rien n'est perdu. */
const parts = text => {
  const out = [];
  let rest = text;
  while (rest.length > MAX_TEXT) {
    const nl = rest.lastIndexOf('\n', MAX_TEXT);
    const at = nl > MAX_TEXT / 2 ? nl : MAX_TEXT;
    out.push(rest.slice(0, at));
    rest = rest.slice(at).trimStart();
  }
  return [...out, rest];
};
exports.parts = parts;

/** À l'administrateur qui a lancé le démarchage ; hors fenêtre de 24 h : alerte par modèle. */
const tellAdmin = async (c, text) => {
  if (c.sentBy && (await isAdminPhone(c.sentBy)) && (await windowOpen(c.sentBy))) {
    const [start, ...next] = parts(text);
    const r = await sendText(c.sentBy, start);
    for (const p of r.ok ? next : []) await sendText(c.sentBy, p);
    if (r.ok) return;
  }
  const [first, ...rest] = text.split('\n');
  await alertAdmins({ source: 'merchant', sourcePhone: c.phone, who: `Démarchage ${c.name}`, summary: first, details: rest.join('\n').trim() });
};
exports.tellAdmin = tellAdmin;

const cut = (s, n) => (String(s).length > n ? `${String(s).slice(0, n - 1)}…` : String(s));

/** Où en est ce restaurant, en une ligne. */
const progress = c => {
  if (c.stoppedAt) return `arrêté (${c.stopReason || 'STOP'}), plus aucun message ne partira`;
  return [
    c.locationOkAt ? `adresse : ${place(c)}` : 'adresse à confirmer',
    c.outlets ? `autres points de vente : ${c.outlets}` : null,
    c.pickupOk === true ? 'notre livreur peut récupérer' : c.pickupOk === false ? 'pas de récupération par notre livreur' : null,
    c.prepTime ? `commande prête en : ${c.prepTime}` : null,
    c.status === 'app' ? "essaie l'application" : c.appPresentedAt ? 'application expliquée' : c.appConsentAt ? "intéressé par l'application" : c.appAskedAt ? 'application proposée' : null,
    c.menuConsentAt || c.logoConsentAt ? `accord : ${[c.menuConsentAt && 'menu', c.logoConsentAt && 'logo'].filter(Boolean).join(' et ')}` : c.mediaAskedAt ? 'accord menu et logo demandé' : null,
  ]
    .filter(Boolean)
    .join(' ; ');
};
exports.progress = progress;

/** Réponses proposées, sous le compte rendu : textes exacts, que l'administrateur valide ou corrige. */
const draftText = (c, drafts) => {
  const lines = (drafts?.replies || []).map((r, i) => `${i + 1}. ${r.question ? `(${texts.QUESTIONS[r.question].label}) « ${texts.QUESTIONS[r.question].text} »` : `« ${r.text} »`}`);
  const consent = drafts?.consent ? `\nIl semble donner son accord par écrit : « ${drafts.consent} ».` : '';
  if (!lines.length) return `${consent}\n\nJe ne lui ai rien répondu : dites-moi quoi écrire.`;
  return `${consent}\n\nJe ne lui ai rien répondu. Réponses possibles pour ${c.name} :\n${lines.join('\n')}\n\nDites-moi laquelle envoyer, corrigez-la, ou dictez la vôtre.`;
};

/** Rapporte tous les messages échangés depuis le dernier compte rendu, avec les réponses proposées. Ne lève jamais. */
exports.report = async (phone, drafts = null) => {
  try {
    const c = await repos.waOutreach.get(phone);
    if (!c) return;
    const since = c.reportedAt || c.firstSentAt || c.createdAt;
    const rows = (await repos.waConversations.listByPhone(phone, { sinceIso: since, limit: 40 })).filter(m => new Date(m.createdAt) > new Date(since));
    if (!rows.some(m => m.direction === 'in')) return;
    // Messages transmis mot pour mot, jamais raccourcis (décision du 25/12/2026).
    // Le premier message (modèle) n'est pas répété : l'administrateur l'a lui-même envoyé.
    const lines = rows.filter(m => m.direction === 'in' || m.kind !== 'template').map(m => `${m.direction === 'in' ? c.name : 'Nous'} : ${texts.readable(m.body)}`);
    const wait = !c.stoppedAt && c.mode === 'manual' ? draftText(c, drafts) : '';
    await tellAdmin(c, `${label(c)} a répondu.\n\n${lines.join('\n')}\n\nPoint : ${progress(c)}.${c.stoppedAt ? '' : `\nProchaine étape : ${texts.nextStep(c).replace(/ \(question \w+\)/g, '')}.`}\nNuméro : ${phone}${wait}`);
    await repos.waOutreach.update(phone, { reportedAt: rows[rows.length - 1].createdAt });
  } catch (e) {
    console.error(`❌ [DEMARCHAGE] compte rendu ${phone} : ${e.message}`);
  }
};

// ── Accords et arrêt ────────────────────────────────────────────────────────

/** La citation est-elle dans un message REÇU de ce restaurant ? (le modèle n'invente pas un accord) */
exports.quoted = async (phone, quote) => {
  const q = texts.norm(quote);
  if (!q) return false;
  const rows = await repos.waConversations.listByPhone(phone, { sinceIso: new Date(Date.now() - 7 * 864e5).toISOString(), limit: 60 });
  return rows.some(m => m.direction === 'in' && ` ${texts.norm(m.body)} `.includes(` ${q} `));
};

const proof = event => `${event.button?.id ? `Bouton « ${event.button.title || ''} »` : `« ${cut(event.quote || event.text || '', 300)} »`}, message ${event.messageId || '?'}, ${nowIso()}`;
exports.proof = proof;

const buttons = (to, body, list) => send({ to, type: 'interactive', reference: `outreachq_${to}`, interactive: { kind: 'buttons', body, buttons: list.map(([action, title]) => ({ id: `${to}:${action}`, title })) } }, 'Démarchage (question)', 'ai');
const sentOr = r => (r.ok ? { ok: true } : { error: `Envoi refusé : ${r.data?.message || r.status}` });

/** Question d'accord : présenter l'application ? Une seule fois. */
exports.askApp = async c => {
  if (c.appConsentAt) return { error: "Il a déjà accepté la présentation de l'application." };
  if (c.appAskedAt) return { error: 'Question déjà posée : ne pas insister.' };
  const r = await buttons(c.phone, texts.APP_QUESTION, [
    ['ot_app_yes', "Oui, ça m'intéresse"],
    ['ot_app_no', 'Non merci'],
  ]);
  if (r.ok) await repos.waOutreach.update(c.phone, { appAskedAt: nowIso() });
  return sentOr(r);
};

/** Accord enregistré (preuve), puis présentation fixe de l'application. */
exports.presentApp = async (c, evidence) => {
  if (c.appPresentedAt) return { error: 'Application déjà présentée.' };
  await repos.waOutreach.update(c.phone, { appConsentAt: c.appConsentAt || nowIso(), appConsentProof: c.appConsentProof || evidence, status: 'talking' });
  const r = await buttons(c.phone, texts.APP_PRESENTATION, [
    ['ot_try_yes', 'Oui, guidez-moi'],
    ['ot_try_no', 'Pas maintenant'],
  ]);
  if (r.ok) await repos.waOutreach.update(c.phone, { appPresentedAt: nowIso() });
  return sentOr(r);
};

/** Il veut essayer l'application : l'agent de recrutement le guide (vidéos, création de boutique). */
exports.handToRecruit = async c => {
  await repos.waRecruits.upsert({ phone: c.phone, name: c.name, status: 'replied', note: `Démarchage : ${progress(c)}`.slice(0, 300), invitedBy: c.sentBy });
  await repos.waOutreach.update(c.phone, { status: 'app' });
  return sentOr(await sendText(c.phone, texts.APP_NEXT, 'ai'));
};

/** Question d'accord : menu et logo. Une seule fois. */
exports.askMedia = async c => {
  if (c.menuConsentAt || c.logoConsentAt) return { error: 'Accord menu / logo déjà donné.' };
  if (c.mediaAskedAt) return { error: 'Question déjà posée : ne pas insister.' };
  const r = await buttons(c.phone, texts.MEDIA_QUESTION, [
    ['ot_media_yes', "Oui, d'accord"],
    ['ot_media_no', 'Non'],
  ]);
  if (r.ok) await repos.waOutreach.update(c.phone, { mediaAskedAt: nowIso(), status: 'talking' });
  return sentOr(r);
};

/** Sa boutique relais est prête : lien et demande de confirmation. Mêmes boutons que l'accord menu / logo. */
exports.askShop = async (c, body) => {
  if (c.menuConsentAt) return { error: 'Il a déjà donné son accord.' };
  const r = await buttons(c.phone, body, [
    ['ot_media_yes', "Oui, d'accord"],
    ['ot_media_no', 'Non'],
  ]);
  if (r.ok) await repos.waOutreach.update(c.phone, { mediaAskedAt: nowIso(), status: 'talking' });
  return sentOr(r);
};

const SHOP_REF = 'otshop_';
/** Même demande, fenêtre de 24 h fermée : modèle Meta approuvé (relay_confirm). */
exports.askShopTemplate = async (c, name, link) => {
  if (c.menuConsentAt) return { error: 'Il a déjà donné son accord.' };
  const template = { name: texts.SHOP_TEMPLATE.name, language: 'fr', bodyParams: [name, link], buttons: ['ot_media_yes', 'ot_media_no'].map(a => ({ payload: `${c.phone}:${a}` })) };
  const r = await send({ to: c.phone, type: 'template', reference: `${SHOP_REF}${c.phone}`, template }, 'Boutique prête (modèle)', 'ai');
  if (r.ok) await repos.waOutreach.update(c.phone, { mediaAskedAt: nowIso(), status: 'talking' });
  return sentOr(r);
};

/** Accord daté pour le menu et / ou le logo. */
exports.recordMedia = async (c, { menu, logo }, evidence) => {
  const at = nowIso();
  await repos.waOutreach.update(c.phone, { ...(menu ? { menuConsentAt: at } : {}), ...(logo ? { logoConsentAt: at } : {}), mediaConsentProof: evidence, status: 'relay_ok' });
  return { ok: true };
};

/** STOP ou refus : plus aucun message, pas même un accusé ; sa boutique relais est masquée. */
exports.stop = async (c, reason) => {
  await require('../../relay/relayOwner')
    .hideRelayShop(c.phone)
    .catch(async e => {
      console.error(`❌ [DEMARCHAGE] boutique relais de ${c.phone} non masquée : ${e.message}`);
      await tellAdmin(c, `${label(c)} refuse, mais sa boutique n'a pas pu être masquée : dites « masque la boutique ${c.name} ».`);
    });
  if (!c.stoppedAt) await repos.waOutreach.update(c.phone, { status: 'stopped', stoppedAt: nowIso(), stopReason: String(reason || 'STOP').slice(0, 200) });
  return { ok: true };
};
