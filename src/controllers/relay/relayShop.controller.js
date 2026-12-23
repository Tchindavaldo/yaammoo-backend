// Boutiques relais (admin) : POST /fastfood/admin/relay (création), GET /fastfood/admin/relay (liste).
// Service : services/relay/relayShop.service.js. Doc : architecture/relay-shops.md.
const { createRelayShop, listRelayShops } = require('../../services/relay/relayShop.service');

const ALLOWED = ['merchantPhone', 'alias', 'realName', 'orderLeadTime', 'cities', 'openTime', 'closeTime', 'platformDeliveryZones', 'platformExpressZones'];

exports.createRelayShopController = async (req, res) => {
  const body = req.body || {};
  const unknown = Object.keys(body).filter(k => !ALLOWED.includes(k));
  if (unknown.length) return res.status(400).json({ success: false, message: `Champ non autorisé : ${unknown.join(', ')}` });
  if (typeof body.merchantPhone !== 'string' || !body.merchantPhone.trim()) return res.status(400).json({ success: false, message: 'merchantPhone requis' });
  if (typeof body.alias !== 'string' || !body.alias.trim()) return res.status(400).json({ success: false, message: 'alias requis' });
  if (body.orderLeadTime !== undefined && !(Number.isInteger(body.orderLeadTime) && body.orderLeadTime >= 0)) {
    return res.status(400).json({ success: false, message: 'orderLeadTime : entier de minutes >= 0' });
  }
  if (body.cities !== undefined && !(Array.isArray(body.cities) && body.cities.every(c => typeof c === 'string'))) {
    return res.status(400).json({ success: false, message: 'cities : tableau de chaînes' });
  }
  for (const k of ['realName', 'openTime', 'closeTime']) {
    if (body[k] !== undefined && typeof body[k] !== 'string') return res.status(400).json({ success: false, message: `${k} : chaîne attendue` });
  }
  try {
    const { httpStatus, ...result } = await createRelayShop({ ...body, createdBy: req.user?.uid });
    return res.status(httpStatus || 200).json(result);
  } catch (e) {
    console.error('❌ [RELAY] createRelayShop', e);
    return res.status(500).json({ success: false, message: e.message });
  }
};

exports.listRelayShopsController = async (req, res) => {
  try {
    return res.status(200).json({ success: true, data: await listRelayShops() });
  } catch (e) {
    console.error('❌ [RELAY] listRelayShops', e);
    return res.status(500).json({ success: false, message: e.message });
  }
};
