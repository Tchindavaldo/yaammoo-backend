// POST /qezaly/webhook : événements de Qezaly sur les comptes Netflix des bonus.
// Corps BRUT (express.raw) : la signature se calcule sur les octets reçus, avant tout parsing.
const { verifySignature } = require('../../services/netflix/qezaly.client');
const { handleQezalyEvent } = require('../../services/netflix/accountEvents.service');
const validateQezalyEvent = require('../../utils/validator/validateQezalyEvent');

exports.receiveQezalyEvent = async (req, res) => {
  const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
  const signed = verifySignature({
    timestamp: req.get('X-Partner-Timestamp'),
    signature: req.get('X-Partner-Signature'),
    method: req.method,
    path: req.originalUrl.split('?')[0],
    body: raw,
  });
  if (!signed) {
    console.warn('⚠️ [NETFLIX] Événement refusé : signature absente, invalide ou expirée');
    return res.status(401).json({ success: false, message: 'Signature invalide' });
  }

  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    return res.status(400).json({ success: false, message: 'JSON invalide' });
  }
  const errors = validateQezalyEvent(event);
  if (errors.length) return res.status(400).json({ success: false, message: 'Événement invalide', errors });

  try {
    const { handled } = await handleQezalyEvent(event);
    return res.status(200).json({ success: true, handled });
  } catch (e) {
    // Qezaly renvoie l'événement. Son contenu (code de connexion) n'est jamais journalisé.
    console.error(`❌ [NETFLIX] ${event.event} pour ${event.account_id} : ${e.message}`);
    return res.status(500).json({ success: false, message: e.message });
  }
};
