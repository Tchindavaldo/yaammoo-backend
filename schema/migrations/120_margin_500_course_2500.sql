-- ============================================================================
-- 120 — Marge à 500 F, prix de livraison accepté jusqu'à 2500 F
-- ============================================================================
-- Décision du 25/12/2026. Avant : marge 200 (300 dès 3500 F de brut), limite 1400.
-- Le palier 2 passe aussi à 500 : sinon un plat cher rapporterait moins qu'un petit plat.
-- Doc : architecture/pricing.md, pricing-margin-risk.md. Idempotente.
-- ============================================================================

UPDATE settings_pricing SET value = '500'::jsonb,  updated_at = now() WHERE key IN ('fastfood_margin', 'fastfood_margin_tier_2_margin');
UPDATE settings_pricing SET value = '2500'::jsonb, updated_at = now() WHERE key = 'fastfood_min_covered_course';
