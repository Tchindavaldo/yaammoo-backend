// Modèle Meta du code de connexion (migration 114), catégorie AUTHENTICATION : Meta impose le
// texte (« <code> est votre code de vérification. »), l'avertissement de sécurité, la durée et
// le bouton « Copier le code ». Une approbation ne vaut que pour UN compte WhatsApp (test et
// prod ont chacun le leur). À lancer sur la machine Fly (clé du module en env) :
//   node scripts/submit-login-code-template.js           numéro et modèles du compte (lecture seule)
//   node scripts/submit-login-code-template.js submit    soumet, sauf si un modèle approuvé convient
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

const isLoginCode = t => t.category === 'AUTHENTICATION' && t.language === 'fr';
/** Utilisable tel quel par whatsappLoginCode.service : un code dans le texte, un seul bouton. */
const isUsable = t => isLoginCode(t) && t.status === 'APPROVED' && (t.components || []).find(c => c.type === 'BUTTONS')?.buttons?.length === 1;

/** Tous les modèles du compte, page par page. */
async function allTemplates() {
  const all = [];
  let after;
  do {
    const r = await wa.listTemplates({ limit: 100, ...(after && { after }) });
    // Liste illisible = on s'arrête : jamais de soumission sans savoir ce qui existe déjà.
    if (!r.ok || !Array.isArray(r.data?.templates)) throw new Error(`Liste des modèles illisible : ${JSON.stringify(r)}`);
    all.push(...r.data.templates);
    after = r.data.next;
  } while (after);
  return all;
}

async function main() {
  console.log('Numéro expéditeur :', await wa.myPhone());
  const all = await allTemplates();
  console.log(`Modèles du compte (${all.length}) :`);
  all.forEach(t => console.log(`  ${t.status} | ${t.category} | ${t.name} (${t.language})${t.rejected_reason && t.rejected_reason !== 'NONE' ? ` | ${t.rejected_reason}` : ''}`));

  const usable = all.filter(isUsable);
  if (usable.length) console.log(`Déjà approuvé pour un code de connexion : ${usable.map(t => t.name).join(', ')}. Rien à soumettre : mettre ce nom dans le réglage otp_whatsapp_template.`);
  else console.log('Aucun modèle approuvé pour un code de connexion sur ce compte.');
  if (process.argv[2] !== 'submit' || usable.length) return true;

  const known = all.find(t => t.name === TEMPLATE && isLoginCode(t));
  if (known) {
    console.log(`${TEMPLATE} existe déjà (${known.status}) : rien n'est soumis.`);
    return true;
  }
  const r = await wa.createTemplate(BODY);
  console.log(TEMPLATE, JSON.stringify(r));
  return r.ok;
}

main()
  .then(ok => process.exit(ok ? 0 : 1))
  .catch(e => {
    console.error(e.message);
    process.exit(1);
  });
