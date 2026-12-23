-- ============================================================================
-- 109 — Agent relais : création de la boutique depuis le menu du marchand
-- ============================================================================
-- L'agent relais (agent WhatsApp à part, services/relay/) demande « Bonjour, quel est le
-- menu du jour ? » au marchand d'une boutique relais (migration 108), lit sa réponse
-- (texte ou photo), lui fait confirmer la liste puis crée les plats.
--  - relay_shops.menu_state      none | menu_requested | menu_proposed | menu_created
--  - relay_shops.menu_requested_at  date du premier message (ou de la dernière demande)
--  - relay_shops.pending_menu    plats lus en attente de la confirmation du marchand
--                                [{ nom, categorie?, prix: [{ prix, description? }] }]
--  - settings_app.relay_default_stock  stock posé sur un plat créé par l'agent (20) :
--                                le marchand ne le donne pas, la disponibilité est
--                                vérifiée à chaque commande.
-- Idempotente.
-- ============================================================================

ALTER TABLE relay_shops ADD COLUMN IF NOT EXISTS menu_state TEXT NOT NULL DEFAULT 'none';
ALTER TABLE relay_shops ADD COLUMN IF NOT EXISTS menu_requested_at TIMESTAMPTZ;
ALTER TABLE relay_shops ADD COLUMN IF NOT EXISTS pending_menu JSONB;

ALTER TABLE relay_shops DROP CONSTRAINT IF EXISTS relay_shops_menu_state_check;
ALTER TABLE relay_shops ADD CONSTRAINT relay_shops_menu_state_check
  CHECK (menu_state IN ('none', 'menu_requested', 'menu_proposed', 'menu_created'));

INSERT INTO settings_app (key, value, description) VALUES
  ('relay_default_stock', '20'::jsonb, 'Stock pose sur un plat cree par l''agent relais (le marchand ne le donne pas ; disponibilite verifiee a chaque commande).')
ON CONFLICT (key) DO NOTHING;
