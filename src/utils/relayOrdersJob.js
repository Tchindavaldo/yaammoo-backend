// ============================================================================
// relayOrdersJob — Commandes des boutiques relais (migration 110)
// ============================================================================
// Chaque minute : envoi au marchand des commandes dont l'heure limite est atteinte (un
// message par créneau), relance à +5 min, bascule vers une autre boutique à +10 min,
// annulation et remboursement à +15 min, suivi des commandes confirmées toutes les 10 min
// (services/relay/relayOrders.service.js, délais dans settings_app relay_*_minutes).
// Puis les propositions d'un autre plat (dishChoice) : notifications non parties, délais passés.
// Les transitions sont prises en base (état attendu) : deux machines n'agissent qu'une fois.
// ⚠️ Le job tourne tant que la machine tourne : une machine arrêtée (auto-stop) ne relance
// rien avant son réveil. Démarré par src/server.js. Doc : architecture/relay-shops.md.
// ============================================================================
const { tick } = require('../services/relay/relayOrders.service');
const dishChoice = require('../services/order/dishChoice/dishChoice.service');

const EVERY_MS = 60e3;
let timer = null;

exports.startRelayOrdersJob = () => {
  const run = async () => {
    await tick().catch(e => console.error('[relayOrders] échec :', e.message));
    await dishChoice.tick().catch(e => console.error('[dishChoice] échec :', e.message));
    timer = setTimeout(run, EVERY_MS);
    timer.unref?.();
  };
  timer = setTimeout(run, EVERY_MS);
  timer.unref?.();
};
