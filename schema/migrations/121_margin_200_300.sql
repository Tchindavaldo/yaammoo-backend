-- ============================================================================
-- 121 — Marge remise à 200 F (300 F dès 3500 F de brut)
-- ============================================================================
-- Annule la partie « marge » de la migration 120, le même jour (décision du 25/12/2026).
-- La limite de livraison reste à 2500. Doc : architecture/pricing.md. Idempotente.
-- ============================================================================

UPDATE settings_pricing SET value = '200'::jsonb, updated_at = now() WHERE key = 'fastfood_margin';
UPDATE settings_pricing SET value = '300'::jsonb, updated_at = now() WHERE key = 'fastfood_margin_tier_2_margin';
