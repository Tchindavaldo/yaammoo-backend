// Livraison sans scan : réponse du client à « Avez-vous bien reçu la commande ? » depuis la
// notification de l'app (Oui / Non). POST /order/:orderId/receipt-check { received }.
// Service : services/order/receiptCheck.service.js. Champs : interface/orderFields.js (receiptCheckFields).
const { answer } = require('../../services/order/receiptCheck.service');
const { receiptCheckFields } = require('../../interface/orderFields');

exports.answerReceiptCheckController = async (req, res) => {
  const { received } = req.body || {};
  if (typeof received !== receiptCheckFields.received.type) return res.status(400).json({ success: false, message: 'received (booléen) requis' });
  try {
    const r = await answer({ orderId: req.params.orderId, received, via: 'app', userId: req.user?.uid });
    if (!r.ok) return res.status(r.httpStatus || 400).json({ success: false, message: r.error });
    return res.status(200).json({ success: true, status: r.status, data: r.order });
  } catch (e) {
    console.error('❌ [RECEPTION] answerReceiptCheck', e);
    return res.status(500).json({ success: false, message: e.message });
  }
};
