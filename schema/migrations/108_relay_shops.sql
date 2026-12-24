-- ============================================================================
-- 108 — Boutiques relais (troisième option : agent WhatsApp qui commande pour nos clients)
-- ============================================================================
-- Une boutique relais est la boutique d'un marchand qui n'utilise ni l'app ni le mode
-- boutique WhatsApp : l'agent relais lui commande comme un client. Elle est affichée
-- aux clients sous un ALIAS (fastfoods.name) avec la mention « restaurant partenaire ».
--  - relay_shops : ce qui ne doit JAMAIS sortir vers l'app (vrai nom, numéro WhatsApp du
--    marchand), une ligne par boutique relais. fastfoods.extra_data.relayShop = true est
--    le seul marqueur public.
--  - settings_app :
--      relay_login_code_phone     numéro (E.164) qui reçoit le code de connexion d'un
--                                 compte de boutique relais tant que l'alias est actif.
--                                 Vide = connexion refusée pour ces comptes. Saisi en base.
--      relay_default_lead_minutes délai de commande en avance (heure limite d'un créneau)
--                                 d'une boutique relais sans délai propre. 20 (décision du 22/12/2026).
--      home_min_available_menus   passé à 0 (décision du 22/12/2026) : une boutique paraît
--                                 au home dès son premier plat disponible.
-- Idempotente.
-- ============================================================================

CREATE TABLE IF NOT EXISTS relay_shops (
  fastfood_id    TEXT PRIMARY KEY,
  merchant_phone TEXT NOT NULL,                     -- E.164 (+237...)
  real_name      TEXT,                              -- nom réel du marchand, jamais montré aux clients
  status         TEXT NOT NULL DEFAULT 'alias',     -- alias | claimed (le marchand a repris sa boutique)
  created_by     TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS relay_shops_merchant_phone_key ON relay_shops (merchant_phone);
ALTER TABLE relay_shops ENABLE ROW LEVEL SECURITY;

INSERT INTO settings_app (key, value, description) VALUES
  ('relay_login_code_phone', '""'::jsonb, 'Numero (E.164) qui recoit le code de connexion d''un compte de boutique relais tant que l''alias est actif. Vide = connexion refusee pour ces comptes.'),
  ('relay_default_lead_minutes', '20'::jsonb, 'Delai de commande en avance (minutes) d''une boutique relais sans delai propre : heure limite d''un creneau.')
ON CONFLICT (key) DO NOTHING;

UPDATE settings_app SET value = '0'::jsonb, updated_at = now()
WHERE key = 'home_min_available_menus' AND value <> '0'::jsonb;
