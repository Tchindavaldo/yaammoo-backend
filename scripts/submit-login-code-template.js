// Soumet à Meta le modèle du code de connexion (migration 114), catégorie AUTHENTICATION :
// Meta impose le texte (« <code> est votre code de vérification. »), l'avertissement de
// sécurité, la durée et le bouton « Copier le code ». À lancer UNE fois par numéro WhatsApp
// (test et prod ont chacun le leur) sur la machine Fly (clé du module en env) :
//   node scripts/submit-login-code-template.js           soumet
//   node scripts/submit-login-code-template.js status    numéro expéditeur et état du modèle (lecture seule)
const wa = require('../src/services/whatsapp/whatsappModule.client');
const { TEMPLATE, TEMPLATE_MINUTES } = require('../src/services/auth/whatsappLoginCode.service');

const BODY = {
  name: TEMPLATE,
  language: 'fr',
  category: 'AUTHENTICATION',
  components: [
    { type: 'BODY', add_security_recommendation: true },
    { type: 'FOOTER', code_expiration_minutes: TEMPLATE_MINUTES },
    { type: 'BUTTONS', buttons: [{ type: 'OTP', otp_type: 'COPY_CODE' }] },
  ],
};

(async () => {
  console.log('Numéro expéditeur :', await wa.myPhone());
  if (process.argv[2] === 'status') {
    const r = await wa.listTemplates(TEMPLATE);
    const found = (r.data?.templates || []).filter(t => t.name === TEMPLATE);
    console.log(r.ok ? found.map(t => `${t.name} ${t.language} | ${t.category} | ${t.status} | ${t.rejected_reason || '-'}`).join('\n') || 'Modèle absent de ce compte' : JSON.stringify(r));
    process.exit(r.ok ? 0 : 1);
  }
  const r = await wa.createTemplate(BODY);
  console.log(TEMPLATE, JSON.stringify(r));
  process.exit(r.ok ? 0 : 1);
})();
