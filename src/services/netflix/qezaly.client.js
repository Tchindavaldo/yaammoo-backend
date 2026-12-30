// Appels signés vers Qezaly et vérification des événements reçus. Même signature dans les deux
// sens : HMAC-SHA256(secret, "<horodatage>.<MÉTHODE>.<chemin>.<corps>").
// Utilisé par services/netflix/*. Aucun nom ni numéro de client ne part d'ici.
const crypto = require('crypto');
const config = require('../../config/qezaly');

const MAX_AGE_SEC = 300;
const TIMEOUT_MS = 45000; // la machine de Qezaly peut être en veille

const sign = (timestamp, method, path, body) => `sha256=${crypto.createHmac('sha256', config.secret()).update(`${timestamp}.${method}.${path}.${body}`).digest('hex')}`;

/** @returns {boolean} l'événement vient de Qezaly et date de moins de 5 minutes */
exports.verifySignature = ({ timestamp, signature, method, path, body }) => {
  if (!config.secret()) {
    console.error('❌ [NETFLIX] QEZALY_PARTNER_SECRET manquant : événements refusés');
    return false;
  }
  if (!/^\d+$/.test(timestamp || '') || Math.abs(Date.now() / 1000 - Number(timestamp)) > MAX_AGE_SEC) return false;
  const received = Buffer.from(String(signature || ''));
  const expected = Buffer.from(sign(timestamp, method, path, body));
  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
};

/** Lève une erreur avec `code` (code d'erreur de Qezaly, ex. account_busy) si la réponse n'est pas 2xx. */
async function call(method, path, payload) {
  if (!config.isConfigured()) throw Object.assign(new Error('Qezaly non configuré (QEZALY_*)'), { code: 'not_configured' });
  const url = new URL(`${config.apiUrl()}/partners${path}`);
  const body = payload ? JSON.stringify(payload) : '';
  const timestamp = String(Math.floor(Date.now() / 1000));
  const res = await fetch(url, {
    method,
    headers: {
      'X-Partner': config.partnerName(),
      'X-Partner-Timestamp': timestamp,
      'X-Partner-Signature': sign(timestamp, method, url.pathname, body),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body || undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.message || `Qezaly HTTP ${res.status}`), { code: data.error || `http_${res.status}` });
  return data;
}

/**
 * Les trois appels renvoient l'état du compte :
 * { account_id, email, password, paid_until,
 *   order: { reference, state: in_progress | active | blocked | failed, debit_usd } | null,
 *   secure: { task_id, state: in_progress | done | failed } | null }
 */

/** Demande un mois (offre Mobile). La même `reference` ne débite la carte qu'une fois. */
exports.requestAccount = ({ reference, accountId }) => call('POST', '/accounts', { reference, plan_code: 'mobile', ...(accountId ? { account_id: accountId } : {}) });

exports.getAccount = accountId => call('GET', `/accounts/${encodeURIComponent(accountId)}`);

/** Nouveau mot de passe et déconnexion de tous les appareils. */
exports.secureAccount = accountId => call('POST', `/accounts/${encodeURIComponent(accountId)}/secure`);
