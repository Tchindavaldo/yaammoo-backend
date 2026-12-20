// Champs de PATCH /cities/:id (admin) : tous facultatifs, au moins un.
module.exports = {
  name: { type: 'string', description: 'nouveau nom : repercute dans fastfoods.cities' },
  region: { type: 'string' },
  code: { type: 'string', description: '3 lettres majuscules, unique (numero de commande, migration 107)' },
  active: { type: 'boolean', description: 'false = retiree des choix, les boutiques la gardent' },
};
