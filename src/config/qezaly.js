// Qezaly (abonnements payés par carte) : adresse, nom de ce backend chez Qezaly, secret partagé.
// Utilisé par services/netflix/*. Doc : architecture/bonus-netflix.md.
// Lus à chaque appel : un secret Fly changé est pris au redémarrage.

module.exports = {
  /** Base de l'API, ex. https://qezaly-backend-dev.fly.dev/api */
  apiUrl: () => process.env.QEZALY_API_URL,
  /** `yaammoo` (prod) ou `yaammoo-test` */
  partnerName: () => process.env.QEZALY_PARTNER_NAME,
  /** Signe les demandes et vérifie les événements reçus ; différent en prod et en test */
  secret: () => process.env.QEZALY_PARTNER_SECRET,
  isConfigured: () => !!(process.env.QEZALY_API_URL && process.env.QEZALY_PARTNER_NAME && process.env.QEZALY_PARTNER_SECRET),
};
