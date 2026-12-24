// ============================================================================
// validateDeliveryContact — Numéro + description OU note vocale en livraison
// ============================================================================
// Décision du 24/12/2026 : une commande LIVRÉE porte un numéro de contact
// (`delivery.phone`) et de quoi trouver le lieu : une description (`delivery.note`)
// OU une note vocale (`delivery.voiceNoteUri`). L'adresse (`delivery.location`)
// est facultative et ne suffit jamais seule.
//
// Contrôlé AVANT le paiement seulement, jamais dans `validateOrder` : celui-ci
// tourne aussi APRÈS l'encaissement (création de la commande), où un refus
// laisserait un client payé sans commande, et à l'ajout au panier, où ces
// informations ne sont pas encore demandées.
//
// Les commandes en retrait (`delivery.status !== true`) ne sont pas concernées.
// ============================================================================

const isBlank = value => String(value ?? '').trim() === '';

/**
 * @param {Array|Object} items commandes du panier (objets-commande complets)
 * @returns {string|null} message d'erreur, ou null si rien à signaler
 */
function validateDeliveryContact(items) {
  const orders = Array.isArray(items) ? items : items ? [items] : [];

  for (const order of orders) {
    const delivery = order?.delivery;
    if (!delivery || delivery.status !== true) continue;

    if (isBlank(delivery.phone)) return 'Indiquez un numéro de contact pour la livraison.';
    if (isBlank(delivery.note) && isBlank(delivery.voiceNoteUri)) return 'Ajoutez une description ou une note vocale du lieu de livraison.';
  }

  return null;
}

module.exports = { validateDeliveryContact };
