// Modèles Meta du démarchage WhatsApp (migration 115), sur la machine Fly (clé du module en env) :
//   node scripts/submit-outreach-template.js status   numéro d'envoi et état des modèles (lecture seule)
//   node scripts/submit-outreach-template.js          liste d'abord, puis soumet SEULEMENT les modèles absents
// Modèles : les deux premiers messages (récupération sur place, menu du jour) et la commande relais, envoyée
// ensuite aux restaurants d'accord. Le numéro est celui du réglage outreach_sender ; les modèles
// sont propres à chaque numéro. Meta peut changer la catégorie à l'approbation.
const wa = require('../src/services/whatsapp/whatsappModule.client');
const { getOutreachSettings } = require('../src/services/settings/settings.service');
const { templateState } = require('../src/services/whatsapp/outreach/outreach.service');
const { OPENINGS, SHOP_TEMPLATE } = require('../src/services/whatsapp/outreach/outreachTexts');
const relayOrders = require('../src/services/relay/relayOrders.service');

const TEMPLATES = [
  ...Object.values(OPENINGS).map(o => ({ name: o.template, components: [{ type: 'BODY', text: o.text }] })),
  { name: relayOrders.TEMPLATE, components: [{ type: 'BODY', text: relayOrders.TEMPLATE_TEXT, example: { body_text: [['Commande n°DLA-MA2-0012 : 2X Poulet DG']] } }] },
  {
    name: SHOP_TEMPLATE.name,
    components: [
      { type: 'BODY', text: SHOP_TEMPLATE.text, example: { body_text: [['Chez Marie', 'https://yaammoo.rauval.com/shop/exemple']] } },
      { type: 'BUTTONS', buttons: SHOP_TEMPLATE.buttons.map(text => ({ type: 'QUICK_REPLY', text })) },
    ],
  },
];

(async () => {
  const readOnly = process.argv[2] === 'status';
  const { sender } = await getOutreachSettings();
  console.log(`Numéro d'envoi (${sender}) : ${(await wa.myPhone(sender)) || 'inconnu'}`);
  let ok = true;
  for (const t of TEMPLATES) {
    const s = await templateState(t.name, sender);
    console.log(`${t.name} | ${s.status || `erreur : ${s.error}`} | ${s.category || '-'}`);
    // État illisible : on ne soumet pas à l'aveugle.
    if (!s.status) ok = false;
    if (readOnly || s.status !== 'ABSENT') continue;
    const r = await wa.createTemplate({ language: 'fr', category: 'UTILITY', ...t }, sender);
    console.log(`  soumis : ${JSON.stringify(r)}`);
    ok = ok && r.ok;
  }
  process.exit(ok ? 0 : 1);
})();
