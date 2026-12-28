// Photos de plats posées par l'agent admin (outils shop_menus et set_menu_photos) : plusieurs
// photos et plusieurs plats en UN appel, base relue après l'écriture, et compte rendu écrit
// par le code (vécu le 28/12/2026 : l'agent annonçait des photos qui n'étaient pas posées).
// Utilisé par adminTools.js, adminProposalGuard.js et adminAgent.service.js.
// Doc : architecture/whatsapp-ai.md.
const repos = require('../../../repositories');
const { fn } = require('../ai/agentLoop');
const { imagesIn } = require('../ai/merchantImages');

const MAX_MENU_PHOTOS = 3;
const MAX_POSES = 40;

const pnorm = s =>
  String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
const nameOf = menu => menu.name || menu.titre;
const uniq = list => list.filter((u, i, a) => u && a.indexOf(u) === i);
const strings = v => (Array.isArray(v) ? v : [v]).filter(x => typeof x === 'string' && x.trim()).map(x => x.trim());
const realPhotos = (menu, provisional) => uniq([menu.coverImage, ...(menu.images || [])]).filter(u => u !== provisional);
const provisionalImage = () => require('../ai/menuActions').defaultMenuImage();

exports.definitions = [
  fn('shop_menus', "Plats d'une boutique (id, nom, prix, disponible, nombre de vraies photos ; photo provisoire comptée à 0).", { fastFoodId: { type: 'string' } }, ['fastFoodId']),
  fn(
    'set_menu_photos',
    "Pose des photos qu'il a envoyées sur les plats d'une boutique, TOUTES en un seul appel : une entrée de `poses` par photo (ou groupe de photos), avec tous les plats qui la reçoivent. Relit la base et renvoie ce qui est vraiment posé et ce qui a échoué.",
    {
      fastFoodId: { type: 'string' },
      poses: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            images: { type: 'array', items: { type: 'string' }, description: 'Adresses exactes vues dans la conversation ([image https://…]), 3 au plus' },
            plats: { type: 'array', items: { type: 'string' }, description: 'Ids ou noms exacts des plats (shop_menus)' },
          },
          required: ['images', 'plats'],
          additionalProperties: false,
        },
      },
      mode: { type: 'string', enum: ['ajouter', 'remplacer'], description: 'ajouter : à la suite des vraies photos déjà posées ; remplacer : seulement celles-ci' },
    },
    ['fastFoodId', 'poses', 'mode']
  ),
];

/** Photos envoyées par CET administrateur ces 3 derniers jours. */
const receivedFrom = async phone => {
  const sinceIso = new Date(Date.now() - 3 * 864e5).toISOString();
  const history = await repos.waConversations.listByPhone(phone, { sinceIso, limit: 300 });
  return new Set(history.filter(h => h.direction === 'in').flatMap(h => imagesIn(h.body)));
};

/** Plat par id, sinon par nom exact ; un nom porté par plusieurs plats n'est pas deviné. */
const findMenu = (menus, ref) => {
  const byId = menus.find(m => m.id === ref);
  if (byId) return { menu: byId };
  const named = menus.filter(m => pnorm(nameOf(m)) === pnorm(ref));
  if (named.length === 1) return { menu: named[0] };
  return { error: named.length ? 'plusieurs plats portent ce nom : utilise son id' : 'plat introuvable (shop_menus)' };
};

/** Associations demandées -> `wanted` (id du plat -> { menu, images, sent }) et `failed`. */
const plan = ({ list, menus, received, provisional, mode }) => {
  const wanted = new Map();
  const failed = [];
  for (const { images, plats } of list) {
    const unknown = images.some(u => !received.has(u));
    for (const ref of plats) {
      const { menu, error } = findMenu(menus, ref);
      if (error) failed.push({ plat: ref, raison: error });
      else if (unknown) failed.push({ plat: nameOf(menu), raison: "adresse d'image non reçue de lui (copie-la exactement de [image …])" });
      else {
        const prev = wanted.get(menu.id);
        const before = prev?.images || (mode === 'ajouter' ? realPhotos(menu, provisional) : []);
        wanted.set(menu.id, { menu, images: uniq([...before, ...images]).slice(-MAX_MENU_PHOTOS), sent: [...(prev?.sent || []), ...images] });
      }
    }
  }
  return { wanted, failed };
};

/** Bilan du tour (plusieurs appels possibles) : un plat finalement posé n'est plus en échec. */
const remember = (ctx, done, failed) => {
  const prev = ctx.photos || { done: [], failed: [] };
  const names = new Set(done.map(d => pnorm(d.plat)));
  ctx.photos = {
    done: [...prev.done.filter(p => !done.some(d => d.id === p.id)), ...done],
    failed: [...prev.failed, ...failed].filter((f, i, a) => !names.has(pnorm(f.plat)) && a.findIndex(x => x.plat === f.plat) === i),
  };
};

const setMenuPhotos = async (ctx, { fastFoodId, poses, mode }) => {
  const list = (Array.isArray(poses) ? poses : []).map(p => ({ images: uniq(strings(p?.images)), plats: strings(p?.plats) }));
  if (!list.length || list.some(p => !p.images.length || !p.plats.length)) return { error: 'poses requis : une ou plusieurs entrées { images: [adresses], plats: [ids ou noms] }.' };
  if (list.reduce((n, p) => n + p.plats.length, 0) > MAX_POSES) return { error: `${MAX_POSES} plats au plus par appel.` };
  const [received, menus, provisional] = await Promise.all([receivedFrom(ctx.phone), repos.menus.getByFastFood(fastFoodId), provisionalImage()]);
  if (!menus.length) return { error: 'Aucun plat dans cette boutique (find_shop, shop_menus).' };

  const { wanted, failed } = plan({ list, menus, received, provisional, mode });
  const { updateMenuService } = require('../../menu/updateMenu.service');
  const refused = new Map();
  // Un plat à la fois : le serveur de production a peu de mémoire.
  for (const [id, { images }] of wanted) {
    const r = await updateMenuService(id, { coverImage: images[0], coverImageHasBackground: true, images });
    if (!r.success) refused.set(id, r.message);
  }
  // Base relue : seul ce qui s'y trouve est annoncé.
  const after = new Map((await repos.menus.getByFastFood(fastFoodId)).map(m => [m.id, m]));
  const done = [];
  for (const [id, { menu, images, sent }] of wanted) {
    const row = after.get(id);
    const ok = !refused.has(id) && row?.coverImage === images[0] && JSON.stringify(row.images || []) === JSON.stringify(images);
    if (ok) done.push({ id, plat: nameOf(menu), photos: images.length, images: sent });
    else failed.push({ plat: nameOf(menu), raison: refused.get(id) || 'photo absente à la relecture de la base' });
  }
  remember(ctx, done, failed);
  return {
    ok: failed.length === 0,
    posees: done.map(d => ({ plat: d.plat, photos: d.photos })),
    echecs: failed,
    info: "Vérifié en base. Yaammoo ajoute lui-même la liste exacte des plats posés et des échecs à ta réponse : ne la réécris pas, une phrase courte suffit. Corrige d'abord les échecs avec un nouvel appel si tu le peux.",
  };
};

exports.handlers = {
  shop_menus: async (ctx, { fastFoodId }) => {
    const shop = await repos.fastfoods.getById(fastFoodId).catch(() => null);
    if (!shop) return { error: 'Boutique introuvable (find_shop).' };
    const provisional = await provisionalImage();
    const menus = await repos.menus.getByFastFood(fastFoodId);
    return { boutique: shop.name, plats: menus.map(m => ({ id: m.id, nom: nameOf(m), prix: (m.prices || []).map(p => p.price), disponible: m.status !== 'unavailable', photos: realPhotos(m, provisional).length })) };
  },
  set_menu_photos: setMenuPhotos,
};

/** Photos de ces messages : [{ url, legende }], pour signaler celles qui restent à poser. */
exports.photosOf = rows =>
  rows.flatMap(r => {
    const legende = String(r.body)
      .replace(/\[image [^\]]+\]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return imagesIn(r.body).map(url => ({ url, legende }));
  });

/** Compte rendu exact du tour, écrit par le code ; null si aucune photo n'a été traitée. */
exports.report = ctx => {
  if (!ctx.photos) return null;
  const { done, failed } = ctx.photos;
  const used = new Set(done.flatMap(d => d.images));
  const left = (ctx.received || []).filter(p => !used.has(p.url));
  const lines = [];
  if (done.length) lines.push(`Photo posée et vérifiée (${done.length}) :\n${done.map(d => `- ${d.plat}`).join('\n')}`);
  if (failed.length) lines.push(`Pas posée (${failed.length}) :\n${failed.map(f => `- ${f.plat} : ${f.raison}`).join('\n')}`);
  if (left.length) lines.push(`Reçue mais pas encore utilisée (${left.length}) : ${left.map(p => (p.legende ? `« ${p.legende.slice(0, 80)} »` : 'photo sans légende')).join(', ')}. Dites-moi pour quels plats, sans renvoyer la photo.`);
  return lines.join('\n\n') || null;
};

// « La photo est posée », « photos remplacées » : ni une question, ni une négation.
const CLAIM_RE = /\b(remplacee?s?|posee?s?|enregistree?s?|ajoutee?s?|changee?s?|mises? a jour|mises? en place)\b/;
const claimsPhotos = text =>
  String(text)
    .split(/(?<=[.!?])\s|\n/)
    .map(pnorm)
    .some(s => /\b(photos?|images?)\b/.test(s) && CLAIM_RE.test(s) && !s.includes('?') && !/\b(pas|aucune?|non|jamais)\b/.test(s));

/**
 * Contrôle de la réponse finale : après une pose, le compte rendu du code remplace ce que le
 * modèle dit des photos ; des photos reçues et aucune pose, une annonce « posée » est refusée.
 */
exports.checkText = (ctx, text) => {
  const report = exports.report(ctx);
  if (report) return { text: claimsPhotos(text) ? report : `${text}\n\n${report}` };
  if (!ctx.received?.length || ctx.flags.logoSet || !claimsPhotos(text)) return { text };
  if (ctx.flags.photoClaimRefused) return { text: "Aucune photo n'a été posée pour l'instant. Dites-moi pour quels plats sont les photos, sans les renvoyer." };
  ctx.flags.photoClaimRefused = true;
  return { error: "Message non envoyé : tu annonces une photo posée, mais aucune ne l'a été à ce tour. Appelle set_menu_photos (toutes les photos en un appel), ou demande pour quel plat." };
};
