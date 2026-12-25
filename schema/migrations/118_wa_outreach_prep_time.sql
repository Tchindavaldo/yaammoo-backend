-- ============================================================================
-- 118 — Démarchage WhatsApp : délai de préparation donné par le restaurant
-- ============================================================================
-- Deuxième question du déroulé guidé : « au bout de combien de temps une commande est-elle
-- prête, pour envoyer notre livreur ? ». Texte libre court (« 30 min », « 1 h le midi »).
-- À appliquer AVANT le code qui l'écrit. Doc : architecture/whatsapp-outreach.md.
-- Idempotente.
-- ============================================================================

ALTER TABLE wa_outreach_contacts ADD COLUMN IF NOT EXISTS prep_time TEXT;
