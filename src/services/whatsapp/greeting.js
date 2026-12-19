// Détecte un simple salut (« yo », « bonjour », « menu »…) d'un texte WhatsApp.
// Utilisé par admin/adminHome.service.js et ai/shopHome.service.js : le salut reçoit un
// accueil fixe (compteurs, boutons) au lieu d'une réponse libre du modèle.
const GREETING_RE = /^(yo+|salut|bonjour|bonsoir|hello|hey|hi|coucou|cc|menu|accueil)$/i;

/** true si le texte n'est qu'un salut (casse, ponctuation et espaces ignorés). */
exports.isGreeting = text => GREETING_RE.test(String(text || '').replace(/[\s!.?,;:]+/g, ' ').trim());
