// Soumet à Meta le template yam_marchand_invitation (premier message à un marchand approché,
// hors fenêtre de 24 h). À lancer UNE fois sur la machine Fly (clé du module en env) :
// node scripts/submit-recruit-template.js. Les templates sont partagés entre prod et test.
const wa = require('../src/services/whatsapp/whatsappModule.client');

const TEXT = "Bonjour {{1}}, c'est Yaammoo, l'application de commande de repas au Cameroun. Nous aimerions vous aider à vendre vos plats sur l'app. Répondez à ce message et je vous guide pas à pas.";

wa.createTemplate({ name: 'yam_marchand_invitation', language: 'fr', category: 'MARKETING', components: [{ type: 'BODY', text: TEXT, example: { body_text: [['Paul']] } }] }).then(r => {
  console.log(JSON.stringify(r));
  process.exit(r.ok ? 0 : 1);
});
