-- ============================================================================
-- 128 — Commande non disponible : le client choisit un autre plat
-- ============================================================================
-- dish_choices : une proposition par commande payée que le restaurant ne peut pas préparer.
--   state   open       le client n'a pas encore répondu (jusqu'à expires_at)
--           chosen     un autre plat est pris : la commande part chez l'autre restaurant
--           cancelled  annulée par le client, remboursée en entier
--           expired    pas de réponse : annulée et remboursée en entier
--   options JSON : plats trouvés, dans l'ordre (3 montrés au client, le reste en réserve)
--   trial   true = notification d'essai, sans commande (order_id vide) : choisir ne fait rien
--   Une seule proposition par commande, pour toujours : une 2e annulation rembourse.
-- dish_asks : « avez-vous ce plat ? », une ligne par plat proposé et par restaurant.
--   channel app (bouton dans ses notifications) | whatsapp (boutons) | relay (l'agent demande)
--   state   asked -> confirmed | refused -> chosen | not_chosen | expired
-- Délai de réponse : settings_app.relay_client_choice_minutes (déjà en base).
-- RLS sans politique : lu et écrit par le backend seulement (service_role).
-- Idempotente.
-- ============================================================================

CREATE TABLE IF NOT EXISTS dish_choices (
  id             TEXT PRIMARY KEY,
  order_id       TEXT,
  user_id        TEXT NOT NULL,
  fastfood_id    TEXT,
  state          TEXT NOT NULL DEFAULT 'open',
  budget         INTEGER NOT NULL DEFAULT 0,
  options        JSONB NOT NULL DEFAULT '[]'::jsonb,
  previous       JSONB NOT NULL DEFAULT '{}'::jsonb,
  image_url      TEXT,
  chosen_key     TEXT,
  trial          BOOLEAN NOT NULL DEFAULT false,
  expires_at     TIMESTAMPTZ NOT NULL,
  notified_at    TIMESTAMPTZ,
  closed_at      TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT dish_choices_state_check CHECK (state IN ('open', 'chosen', 'cancelled', 'expired')),
  CONSTRAINT dish_choices_order_check CHECK (trial OR order_id IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS dish_choices_order_key ON dish_choices (order_id) WHERE order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS dish_choices_open_idx ON dish_choices (expires_at) WHERE state = 'open';

CREATE TABLE IF NOT EXISTS dish_asks (
  id             TEXT PRIMARY KEY,
  choice_id      TEXT NOT NULL REFERENCES dish_choices (id) ON DELETE CASCADE,
  option_key     TEXT NOT NULL,
  fastfood_id    TEXT NOT NULL,
  channel        TEXT NOT NULL,
  phone          TEXT,
  question       TEXT,
  state          TEXT NOT NULL DEFAULT 'asked',
  answered_at    TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT dish_asks_channel_check CHECK (channel IN ('app', 'whatsapp', 'relay')),
  CONSTRAINT dish_asks_state_check CHECK (state IN ('asked', 'confirmed', 'refused', 'chosen', 'not_chosen', 'expired'))
);
CREATE UNIQUE INDEX IF NOT EXISTS dish_asks_option_key ON dish_asks (choice_id, option_key);
CREATE INDEX IF NOT EXISTS dish_asks_phone_idx ON dish_asks (phone) WHERE state IN ('asked', 'confirmed');

ALTER TABLE dish_choices ENABLE ROW LEVEL SECURITY;
ALTER TABLE dish_asks    ENABLE ROW LEVEL SECURITY;
