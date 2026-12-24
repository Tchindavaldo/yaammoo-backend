-- ============================================================================
-- 112 — Chat livreur <-> client (texte et notes vocales)
-- ============================================================================
-- Voir architecture/chat-livreur-client.md.
--
-- chats : UNE conversation par couple livreur / client. Un panier de plusieurs plats
--   (plusieurs commandes) ou une nouvelle livraison ne coupe donc pas la discussion.
--   driver_read_at / client_read_at  dernière lecture de chacun. Les messages non lus
--   se comptent à partir de là : aucun compteur à tenir à jour, donc aucun écart
--   possible entre deux envois simultanés.
--
-- chat_messages :
--   order_id    commande depuis laquelle le message est parti (historique, litiges)
--   author      driver | client
--   kind        text  : `text` rempli
--               voice : `audio_url` et `duration_ms` remplis
--   local_id    identifiant donné par le téléphone qui écrit. Unique dans la conversation :
--               un renvoi après une coupure ne crée jamais un double.
--
-- chat_unread_counts(compte) : messages non lus de chaque conversation d'un compte, en une
--   seule requête (pastilles de l'app).
-- Idempotente.
-- ============================================================================

CREATE TABLE IF NOT EXISTS chats (
  id              TEXT PRIMARY KEY,
  driver_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  driver_read_at  TIMESTAMPTZ,
  client_read_at  TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chats_driver_client_key UNIQUE (driver_id, client_id)
);
-- La contrainte couvre la recherche par livreur ; celle par client a son index.
CREATE INDEX IF NOT EXISTS idx_chats_client ON chats (client_id);

CREATE TABLE IF NOT EXISTS chat_messages (
  id          TEXT PRIMARY KEY,
  chat_id     TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  order_id    TEXT REFERENCES orders(id) ON DELETE SET NULL,
  author      TEXT NOT NULL,
  kind        TEXT NOT NULL DEFAULT 'text',
  text        TEXT,
  audio_url   TEXT,
  duration_ms INTEGER,
  local_id    TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chat_messages_author_check CHECK (author IN ('driver', 'client')),
  CONSTRAINT chat_messages_content_check CHECK (
    (kind = 'text' AND text IS NOT NULL AND audio_url IS NULL)
    OR (kind = 'voice' AND audio_url IS NOT NULL AND duration_ms IS NOT NULL)
  ),
  CONSTRAINT chat_messages_local_id_key UNIQUE (chat_id, local_id)
);
-- Page de messages (du plus récent au plus ancien) et décompte des non lus.
CREATE INDEX IF NOT EXISTS idx_chat_messages_chat_date ON chat_messages (chat_id, created_at DESC);
-- Suppression d'une commande (`ON DELETE SET NULL`) sans parcourir la table.
CREATE INDEX IF NOT EXISTS idx_chat_messages_order ON chat_messages (order_id);

-- Accès par le backend seulement (clé de service), comme les autres tables.
ALTER TABLE chats ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_messages ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION chat_unread_counts(p_user_id TEXT)
RETURNS TABLE (driver_id TEXT, client_id TEXT, unread BIGINT)
LANGUAGE sql STABLE AS $$
  SELECT c.driver_id, c.client_id, COUNT(*)
  FROM (
    SELECT d.id, d.driver_id, d.client_id, 'client' AS peer, d.driver_read_at AS read_at
    FROM chats d WHERE d.driver_id = p_user_id
    UNION ALL
    SELECT k.id, k.driver_id, k.client_id, 'driver' AS peer, k.client_read_at AS read_at
    FROM chats k WHERE k.client_id = p_user_id
  ) c
  JOIN chat_messages m
    ON m.chat_id = c.id
   AND m.author = c.peer
   AND m.created_at > COALESCE(c.read_at, '-infinity'::timestamptz)
  GROUP BY c.driver_id, c.client_id;
$$;

NOTIFY pgrst, 'reload schema';
