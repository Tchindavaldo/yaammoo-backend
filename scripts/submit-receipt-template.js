// Soumet à Meta le template yam_confirmation_reception (question au CLIENT, livraison sans scan,
// whatsapp/clientReceipt.service.js). À lancer UNE fois sur une machine Fly (clé du module en env) :
// node scripts/submit-receipt-template.js. Les templates sont partagés entre prod et test.
const wa = require('../src/services/whatsapp/whatsappModule.client');

const TEXT = "Bonjour, la boutique {{1}} indique vous avoir livré la commande n°{{2}} ({{3}}) le {{4}}, mais le QR code n'a pas pu être scanné. Avez-vous bien reçu cette commande ?";

wa.createTemplate({
  name: 'yam_confirmation_reception',
  language: 'fr',
  category: 'UTILITY',
  components: [
    { type: 'BODY', text: TEXT, example: { body_text: [['Chez Mama', 'DLA-MA2-0012', 'Poulet DG x1', '19/12']] } },
    { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Oui, reçue' }, { type: 'QUICK_REPLY', text: 'Non' }] },
  ],
}).then(r => {
  console.log(JSON.stringify(r));
  process.exit(r.ok ? 0 : 1);
});
