// Commande non disponible : le client choisit un autre plat (routes /dish-choice).
// Doc : architecture/dish-choice.md.

/** POST /dish-choice/:choiceId/choose */
exports.chooseDishFields = {
  key: { type: 'string', required: true }, // options[].key de la proposition
  // Boisson(s) prises à la place de celles qui manquent ; absent = sans boisson, remboursé.
  drinks: { type: 'array', required: false, items: { name: { type: 'string', required: true }, quantity: { type: 'number', required: false } } },
};
