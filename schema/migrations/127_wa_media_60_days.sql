-- ============================================================================
-- 127 — Fichiers WhatsApp gardés 60 jours, vidéos comprises
-- ============================================================================
-- Décision du 31/12/2026. wa_voice_files (migration 126) garde aussi les vidéos : le type est dans
-- mime_type. La durée suit ai_conversation_retention_days, passée de 30 à 60.
-- Doc : architecture/whatsapp-ai.md. Idempotente (une valeur changée à la main est gardée).
-- ============================================================================

UPDATE settings_app SET value = '60'::jsonb WHERE key = 'ai_conversation_retention_days' AND value = '30'::jsonb;
