// ============================================================================
// orderTransitionNotif — Notification d'un changement de statut de commande
// ============================================================================
// Texte et destinataire selon la transition ; null = aucune notification. Fonction pure.
// Utilisé par updateOrders.service (et dishChoice : nouvelle commande du plat choisi).
// ============================================================================
const buildTransitionNotif = ({ prevStatus, newStatus, order, merchantUserId }) => {
  const menuName = order.menu?.name || order.menu?.titre || 'Menu';
  const qty = order.quantity || 1;
  const total = order.total || 0;
  const bodyBase = `${menuName} x${qty} — ${total} FCFA`;

  if (prevStatus === 'pendingToBuy' && newStatus === 'pending' && merchantUserId) {
    return { targetUserId: merchantUserId, type: 'order_new', title: 'Nouvelle commande', body: bodyBase, orderId: order.id, route: '/(tabs)/boutique' };
  }
  if (prevStatus === 'pending' && newStatus === 'processing') {
    return { targetUserId: order.userId, type: 'order_status', title: 'Commande acceptée', body: bodyBase, orderId: order.id, route: '/(tabs)/cart?section=active' };
  }
  if (prevStatus === 'processing' && newStatus === 'finished') {
    return { targetUserId: order.userId, type: 'order_status', title: 'Commande prête', body: bodyBase, orderId: order.id, route: '/(tabs)/cart?section=finished' };
  }
  if (prevStatus === 'finished' && newStatus === 'delivering') {
    return { targetUserId: order.userId, type: 'order_delivering', title: 'En livraison', body: bodyBase, orderId: order.id, route: '/(tabs)/cart?section=finished' };
  }
  if (prevStatus === 'delivering' && newStatus === 'delivered') {
    return { targetUserId: order.userId, type: 'order_status', title: 'Livrée', body: bodyBase, orderId: order.id, route: '/(tabs)/cart?section=finished' };
  }
  if (newStatus === 'cancelByUser' && merchantUserId) {
    return { targetUserId: merchantUserId, type: 'order_cancel_by_user', title: 'Commande annulée par le client', body: bodyBase, orderId: order.id, route: '/(tabs)/notifications' };
  }
  if (newStatus === 'cancelByFastFood') {
    return { targetUserId: order.userId, type: 'order_cancel_by_merchant', title: 'Commande annulée par le resto', body: bodyBase, orderId: order.id, route: '/(tabs)/notifications' };
  }
  return null;
};

module.exports = { buildTransitionNotif };
