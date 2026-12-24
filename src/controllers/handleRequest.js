// ============================================================================
// handleRequest — enveloppe commune des controllers « valide, appelle, répond »
// ============================================================================
// Un service rend `{ status, data }`, ou un refus `{ status, code, message, data? }`.
// Réponses : succès `{ success: true, data }`, refus `{ success: false, code, message,
// data? }`, payload invalide 400 `{ success: false, message: [{ field, message }] }`.
// ============================================================================

const send = (res, { status, data, code, message }) => (status < 300 ? res.status(status).json({ success: true, data }) : res.status(status).json({ success: false, code, message, ...(data ? { data } : {}) }));

const bodyOf = req => req.body || {};

/**
 * @param {string} name nom du controller, dans les logs
 * @param {((payload: object) => Array)|null} validate validateur du payload
 * @param {(req: object, payload: object) => Promise<object>} service
 * @param {(req: object) => object} [payloadOf] où lire le payload (défaut : le corps)
 */
const handleRequest =
  (name, validate, service, payloadOf = bodyOf) =>
  async (req, res) => {
    try {
      const payload = payloadOf(req);
      const errors = validate ? validate(payload) : [];
      if (errors.length > 0) return res.status(400).json({ success: false, message: errors });
      return send(res, await service(req, payload));
    } catch (error) {
      console.error(`${name}:`, error);
      return res.status(500).json({ success: false, message: error.message });
    }
  };

module.exports = { handleRequest };
