// Commande non disponible : proposition de plats (client) et « Oui, disponible » (restaurant).
// Routes : routes/dishChoiceRoutes.js. Services : services/order/dishChoice/. Champs : interface/dishChoiceFields.js.
const { getChoice, choose, cancel } = require('../../services/order/dishChoice/dishChoice.service');
const { answerFromApp } = require('../../services/order/dishChoice/dishAsks.service');
const { chooseDishFields } = require('../../interface/dishChoiceFields');

const run = fn => async (req, res) => {
  try {
    const { ok, status, ...rest } = await fn(req);
    return res.status(ok ? 200 : status || 400).json({ success: ok, ...rest });
  } catch (e) {
    console.error('❌ [dishChoice]', e);
    return res.status(500).json({ success: false, message: e.message });
  }
};

/** Payload de `choose` : null si valide, sinon le message d'erreur. */
const refusalOf = ({ key, drinks }) => {
  if (typeof key !== chooseDishFields.key.type || !key) return 'key (texte) requis';
  if (drinks === undefined) return null;
  if (!Array.isArray(drinks) || drinks.length > 10) return 'drinks : tableau attendu';
  const bad = drinks.some(d => typeof d?.name !== 'string' || (d.quantity !== undefined && !(Number.isInteger(d.quantity) && d.quantity > 0 && d.quantity <= 50)));
  return bad ? 'drinks : { name, quantity } attendu' : null;
};

exports.getDishChoice = run(req => getChoice(req.params.choiceId, req.user.uid));
exports.cancelDishChoice = run(req => cancel(req.params.choiceId, req.user.uid));
exports.chooseDish = run(req => {
  const message = refusalOf(req.body || {});
  if (message) return { ok: false, status: 400, message };
  return choose(req.params.choiceId, req.user.uid, { key: req.body.key, drinks: req.body.drinks });
});
exports.getDishAsk = run(req => answerFromApp(req.params.askId, req.user.uid, { read: true }));
exports.confirmDishAsk = run(req => answerFromApp(req.params.askId, req.user.uid));
