// Soumet à Meta le template yam_relais_menu_jour : premier message de l'agent relais au
// marchand d'une boutique relais, hors fenêtre de 24 h (migration 109). Même texte que le
// message libre de services/relay/relayMenu.service.js. À lancer UNE fois par numéro
// WhatsApp (test et prod ont chacun le leur) sur la machine Fly (clé du module en env) :
// node scripts/submit-relay-template.js. Meta peut changer la catégorie à l'approbation.
const wa = require('../src/services/whatsapp/whatsappModule.client');
const { FIRST_MESSAGE, TEMPLATE } = require('../src/services/relay/relayMenu.service');

wa.createTemplate({ name: TEMPLATE, language: 'fr', category: 'UTILITY', components: [{ type: 'BODY', text: FIRST_MESSAGE }] }).then(r => {
  console.log(JSON.stringify(r));
  process.exit(r.ok ? 0 : 1);
});
