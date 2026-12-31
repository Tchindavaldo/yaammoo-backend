-- ============================================================================
-- 125 — Boutique relais à plusieurs points de vente
-- ============================================================================
-- Une seule boutique dans l'app. Le point principal reste dans relay_shops (numéro) et
-- fastfoods (adresse, position) ; les autres points sont ici, chacun avec les quartiers qu'il
-- sert (noms de relay_delivery_grid). Privée comme relay_shops : les numéros se saisissent en
-- base, jamais dans le dépôt. Doc : architecture/relay-shops.md. Idempotente.
-- ============================================================================

CREATE TABLE IF NOT EXISTS relay_outlets (
  id              TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
  fastfood_id     TEXT NOT NULL REFERENCES relay_shops (fastfood_id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  address         TEXT,
  latitude        DOUBLE PRECISION,
  longitude       DOUBLE PRECISION,
  merchant_phone  TEXT NOT NULL UNIQUE,             -- E.164 (+237...)
  zones           TEXT[] NOT NULL DEFAULT '{}',     -- quartiers servis par ce point
  active          BOOLEAN NOT NULL DEFAULT true,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_relay_outlets_fastfood ON relay_outlets (fastfood_id);
ALTER TABLE relay_outlets ENABLE ROW LEVEL SECURITY;
