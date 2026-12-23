// Soumet à Meta les templates de l'agent relais (migrations 109-110), hors fenêtre de 24 h :
//   yam_relais_menu_jour : premier message au marchand (« Bonjour, quel est le menu du jour ? »)
//   yam_relais_commande  : commandes d'un créneau quand le marchand n'a pas écrit depuis 24 h
// Mêmes textes que relayMenu.service.js et relayOrders.service.js. À lancer UNE fois par numéro
// WhatsApp (test et prod ont chacun le leur) sur la machine Fly (clé du module en env) :
// node scripts/submit-relay-template.js. Meta peut changer la catégorie à l'approbation.
const wa = require('../src/services/whatsapp/whatsappModule.client');
const relayMenu = require('../src/services/relay/relayMenu.service');
const relayOrders = require('../src/services/relay/relayOrders.service');

const TEMPLATES = [
  { name: relayMenu.TEMPLATE, language: 'fr', category: 'UTILITY', components: [{ type: 'BODY', text: relayMenu.FIRST_MESSAGE }] },
  { name: relayOrders.TEMPLATE, language: 'fr', category: 'UTILITY', components: [{ type: 'BODY', text: relayOrders.TEMPLATE_TEXT, example: { body_text: [['Commande n°DLA-MA2-0012 : 2X Poulet DG ; Commande n°DLA-MA2-0013 : 1X Ndolé']] } }] },
];

(async () => {
  let ok = true;
  for (const t of TEMPLATES) {
    const r = await wa.createTemplate(t);
    console.log(t.name, JSON.stringify(r));
    ok = ok && r.ok;
  }
  process.exit(ok ? 0 : 1);
})();
