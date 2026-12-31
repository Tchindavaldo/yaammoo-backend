-- ============================================================================
-- 123 — Comptes Netflix de Yaammoo (bonus Netflix, ouverts par Qezaly)
-- ============================================================================
-- Un compte appartient à Yaammoo et sert à plusieurs clients, l'un après l'autre. Qezaly
-- paie l'abonnement par carte et ne connaît jamais le client : seule cette base sait qui
-- utilise quel compte, et jusqu'à quand. Détail : architecture/bonus-netflix.md.
--
--  - netflix_accounts     : les comptes et leur utilisateur du moment.
--  - netflix_account_uses : historique, une ligne par bonus livré.
--  - wa_admin_alerts      : nouvelle source « netflix » (alertes au super-administrateur).
--
-- Idempotente.
-- ============================================================================

CREATE TABLE IF NOT EXISTS netflix_accounts (
  id                  TEXT PRIMARY KEY,
  qezaly_id           TEXT UNIQUE,                     -- identifiant chez Qezaly (null : pas encore demandé)
  email               TEXT,
  paid_until          TIMESTAMPTZ,                     -- fin de l'abonnement payé
  -- preparing : réservé, abonnement ou livraison en cours ; in_use : chez un client ;
  -- securing : mot de passe et appareils en cours de remise à zéro ; free : prêt ;
  -- blocked : non sécurisé, jamais redonné.
  status              TEXT NOT NULL DEFAULT 'preparing' CHECK (status IN ('preparing', 'in_use', 'securing', 'free', 'blocked')),
  -- Client du moment (null quand le compte est libre)
  request_id          TEXT,                            -- bonus_requests.id
  user_id             TEXT,
  bonus_id            TEXT,
  ends_at             TIMESTAMPTZ,                     -- fin du bonus
  -- Suivi de l'étape en cours
  order_reference     TEXT,                            -- abonnement demandé pour ce client (null : compte déjà payé)
  order_requested_at  TIMESTAMPTZ,
  secure_task_id      TEXT,
  attempts            INTEGER NOT NULL DEFAULT 0,
  next_check_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  alerted_at          TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Une réclamation n'a jamais deux comptes en même temps.
CREATE UNIQUE INDEX IF NOT EXISTS idx_netflix_accounts_request ON netflix_accounts (request_id) WHERE request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_netflix_accounts_status ON netflix_accounts (status, next_check_at);
ALTER TABLE netflix_accounts ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS netflix_account_uses (
  request_id  TEXT PRIMARY KEY,
  account_id  TEXT NOT NULL REFERENCES netflix_accounts (id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL,
  bonus_id    TEXT NOT NULL,
  starts_at   TIMESTAMPTZ NOT NULL,
  ends_at     TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_netflix_account_uses_account ON netflix_account_uses (account_id, starts_at DESC);
ALTER TABLE netflix_account_uses ENABLE ROW LEVEL SECURITY;

ALTER TABLE wa_admin_alerts DROP CONSTRAINT IF EXISTS wa_admin_alerts_source_check;
ALTER TABLE wa_admin_alerts ADD CONSTRAINT wa_admin_alerts_source_check
  CHECK (source IN ('merchant', 'driver', 'support', 'netflix'));
