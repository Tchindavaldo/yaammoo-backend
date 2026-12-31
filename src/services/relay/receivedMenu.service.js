// Menu DÉJÀ envoyé par un restaurant (photos de sa carte, PDF, ou texte avec des prix) relu dans le
// journal WhatsApp : chaque photo est lue à part par le modèle (une carte de 10 pages ne tient
// pas dans un seul message), puis les plats sont réunis. Un modèle seul se trompe sur un prix de
// temps en temps (5 lu 6, essai du 25/12/2026) : plusieurs modèles de familles différentes
// lisent chaque page (deux modèles proches font la même erreur), le prix majoritaire est retenu et
// tout désaccord est signalé. N'écrit rien, n'envoie rien : la liste
// est montrée au super-administrateur, qui décide. Utilisé par whatsapp/admin/relayAdmin.js.
// Doc : architecture/relay-shops.md (« Menu déjà reçu »).
const repos = require('../../repositories');
const { chat } = require('../ai/openrouter.client');
const { imagesIn } = require('../whatsapp/ai/merchantImages');
const { pdfsIn, pdfPart, pdfModels } = require('../whatsapp/ai/receivedPdf');
const { sortLine } = require('./menuSorting');

const DAYS = 14;
const MAX_PAGES = 20;
const PARALLEL = 5;
const TRIES = 2; // une page mal lue (réseau, réponse illisible) est relue une fois
const PAGE_TIMEOUT_MS = 40000;
const PDF_TIMEOUT_MS = 120000; // toutes les pages du PDF d'un coup
const RETRY_UNTIL_MS = 20000; // un modèle déjà lent n'est pas relancé : les autres ont lu la page
const PRICE = /\b\d{1,2}[ .]?\d{3}\b|\b\d{3}\b/g;

const norm = s =>
  String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

/** Mots qui ne désignent pas UN restaurant. */
const COMMON = new Set('poulet chicken pizza pizzeria burger grill food fast restaurant resto snack cafe house chez premium bastos yaounde douala braise maison'.split(' '));
/** Mots par lesquels on reconnaît ce restaurant (« My Popeyes » -> popeyes). */
const distinctive = name =>
  norm(name)
    .split(/[^a-z0-9]+/)
    .filter(w => w.length > 3 && !COMMON.has(w));
exports.distinctive = distinctive;
/** Ce mot désigne-t-il le restaurant ? Une lettre d'écart tolérée (« Poweyes » mal lu sur la photo). */
const isNameWord = (word, words) => {
  const w = norm(word).replace(/[^a-z0-9]/g, '');
  return words.some(x => {
    if (w === x) return true;
    if (x.length < 6 || Math.abs(w.length - x.length) > 1) return false;
    let i = 0;
    while (i < w.length && w[i] === x[i]) i++;
    let j = 0;
    while (j < Math.min(w.length, x.length) - i && w[w.length - 1 - j] === x[x.length - 1 - j]) j++;
    return Math.max(w.length, x.length) - i - j <= 1;
  });
};
exports.isNameWord = isNameWord;

const PROMPT = `Lis cette page du menu d'un restaurant du Cameroun et réponds SEULEMENT par un objet JSON :
{"plats":[{"nom":"...","type":"plat","categorie":"...","groupe":"Poulet","prix":[{"prix":4500,"description":"Petit"}]}]}
- type : "boisson" pour tout ce qui se boit (eau, soda, jus, bière, thé, bubble tea, café, milkshake), "extra" pour ce qui s'ajoute à un plat (accompagnement, portion de frites ou de plantain seule, supplément, sauce, emballage, gamelle), "plat" pour le reste (combos et desserts compris).
- groupe : l'aliment principal du plat, "Poulet", "Burger", "Pizza" ou "Autre" (lis sa composition ; un combo avec un burger = Burger).
- Un élément par ligne de la carte, dans l'ordre, avec le titre de sa rubrique en categorie. Prix en FCFA, nombre entier.
- Plusieurs colonnes de prix (Small / Big, Sandwich / Plate, 6 pièces / 12 pièces, 0,33 l / 1 l) : un prix par colonne remplie, description = titre de la colonne juste au-dessus du prix. Une case vide n'est pas un prix. Un seul prix : pas de description, sauf une quantité écrite à côté (« 3 pièces »).
- Garde le nom écrit sur la carte. N'invente ni plat ni prix : prix illisible ou absent, laisse le plat de côté.
- Un emballage ou une gamelle avec un prix, même écrit en bas de page, est un élément de type "extra". Laisse de côté un plat barré.
- Ce n'est pas un menu avec des prix : {"plats":[]}.`;

/** Objet JSON d'une réponse du modèle (blocs de code tolérés), null si illisible. */
const parse = content => {
  const s = String(content || '');
  try {
    const plats = JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1)).plats;
    return Array.isArray(plats) ? plats : null;
  } catch {
    return null;
  }
};

const readWith = async (model, content, timeoutMs) => {
  const start = Date.now();
  for (let i = 0; i < TRIES && Date.now() - start < RETRY_UNTIL_MS; i++) {
    const r = await chat({ models: [model], messages: [{ role: 'user', content }], timeoutMs });
    const plats = r.ok ? parse(r.message.content) : null;
    if (plats) return plats;
    console.warn(`⚠️ [RELAY] page de menu non lue par ${model} (essai ${i + 1}) : ${r.ok ? 'réponse illisible' : r.error}`);
  }
  return null;
};

/** « ½ poulet » et « poulet » restent deux plats différents. */
const key = s => norm(s).replace(/½|\b1\/2\b/g, 'demi').replace(/[^a-z0-9]/g, '');
/** Prix comparables entre deux lectures ; la colonne ne compte que s'il y en a plusieurs. */
const prices = d => {
  const list = Array.isArray(d?.prix) ? d.prix : [];
  return list.map(p => (list.length > 1 ? `${p?.prix}:${key(p?.description).replace(/^0(?=[1-9])/, '')}` : String(p?.prix))).join('|');
};

/** Valeur la plus lue d'un champ ; égalité : la première. */
const majority = (seen, field) => {
  const values = seen.map(x => x?.[field]).filter(Boolean);
  const count = v => values.filter(x => x === v).length;
  return values.reduce((a, b) => (count(b) > count(a) ? b : a), values[0]);
};

/**
 * Plats d'une page selon les lectures : prix de la majorité. `doute` dès qu'une lecture diffère, ne
 * voit pas le plat, ou s'il n'y a qu'une lecture.
 */
const vote = reads => {
  const base = reads.reduce((a, b) => (b.length > a.length ? b : a));
  const same = (list, d, i) => list.find(x => key(x?.nom) === key(d.nom) && key(x?.categorie) === key(d.categorie)) || list.find(x => key(x?.nom) === key(d.nom)) || (list.length === base.length ? list[i] : null);
  return base
    .filter(d => d?.nom)
    .map(d => ({ d, i: base.indexOf(d) }))
    .map(({ d, i }) => {
      const seen = reads.map(l => (l === base ? d : same(l, d, i))).filter(Boolean);
      const votes = x => seen.filter(y => prices(y) === prices(x)).length;
      const best = seen.reduce((a, b) => (votes(b) > votes(a) ? b : a));
      const type = sortLine({ ...d, type: majority(seen, 'type') });
      return { ...d, type, groupe: majority(seen, 'groupe'), prix: best.prix, doute: reads.length < 2 || votes(best) < reads.length };
    });
};

/** Une page, lue par tous les modèles à la fois. null = non lue. */
const readPage = async ({ content, models, timeoutMs = PAGE_TIMEOUT_MS }) => {
  const reads = (await Promise.all(models.map(m => readWith(m, content, timeoutMs)))).filter(Boolean);
  return reads.length ? vote(reads) : null;
};

/** Nom sans le nom du restaurant (« POPEYES BURGER » -> « Burger maison »), capitales adoucies. */
const cleanName = (d, words) => {
  const nom = String(d.nom).trim();
  const kept = nom.split(/\s+/).filter(w => !isNameWord(w, words));
  const base = kept.length < nom.split(/\s+/).length ? `${kept.join(' ') || d.categorie || 'Plat'} maison` : nom;
  return base === base.toUpperCase() || kept.join(' ') === kept.join(' ').toUpperCase() ? base.charAt(0).toUpperCase() + base.slice(1).toLowerCase() : base;
};

/** Pages reçues de ce numéro : { images: [url], pdfs: [url], texts: [texte avec au moins deux prix] }. */
const receivedPages = async phone => {
  const sinceIso = new Date(Date.now() - DAYS * 864e5).toISOString();
  const rows = (await repos.waConversations.listByPhone(phone, { sinceIso, limit: 200 })).filter(m => m.direction === 'in');
  return {
    images: [...new Set(rows.flatMap(m => imagesIn(m.body)))],
    pdfs: [...new Set(rows.flatMap(m => pdfsIn(m.body)))],
    texts: rows.map(m => String(m.body)).filter(b => !imagesIn(b).length && !pdfsIn(b).length && (b.match(PRICE) || []).length >= 2),
  };
};
exports.receivedPages = receivedPages;

/** Même nom dans deux rubriques (« Zaatar » en pizza et en galette) : la rubrique est ajoutée. */
const merge = (pages, words) => {
  const list = [];
  const has = nom => list.some(p => norm(p.nom) === norm(nom));
  for (const d of pages.flat()) {
    const nom = cleanName(d, words);
    const same = list.find(p => norm(p.nom) === norm(nom));
    if (!same) list.push({ ...d, nom });
    else if (d.categorie && norm(d.categorie) !== norm(same.categorie) && !has(`${nom} (${d.categorie})`)) list.push({ ...d, nom: `${nom} (${d.categorie})` });
  }
  return list;
};

/**
 * @param {string} phone numéro du restaurant (E.164)
 * @param {{ ai: object, realName?: string }} p
 * @returns {Promise<{ plats: Array (`doute` = prix à vérifier), pages: number, nonLues: number, ignorees: number }>}
 */
exports.readReceivedMenu = async (phone, { ai, realName }) => {
  const { images, pdfs, texts } = await receivedPages(phone);
  // Le premier modèle d'écoute lit aussi les images ; ceux des agents sont d'autres familles.
  const models = [...new Set([...(ai.audioModels || []).slice(0, 1), ...(ai.models || [])])];
  const all = [
    ...pdfs.map(url => ({ models: pdfModels(ai), timeoutMs: PDF_TIMEOUT_MS, content: [{ type: 'text', text: `${PROMPT}\nCe PDF peut avoir plusieurs pages : lis-les toutes.` }, pdfPart(url)] })),
    ...images.map(url => ({ models, content: [{ type: 'text', text: PROMPT }, { type: 'image_url', image_url: { url } }] })),
    ...(texts.length ? [{ models, content: [{ type: 'text', text: `${PROMPT}\n\nMessages du restaurant :\n${texts.join('\n---\n')}` }] }] : []),
  ];
  const pages = all.slice(0, MAX_PAGES);
  const out = new Array(pages.length);
  let next = 0;
  const worker = async () => {
    while (next < pages.length) {
      const i = next++;
      out[i] = await readPage(pages[i]);
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  const plats = merge(out.filter(Boolean), distinctive(realName));
  return { plats, pages: pages.length, nonLues: out.filter(x => !x).length, ignorees: all.length - pages.length };
};
