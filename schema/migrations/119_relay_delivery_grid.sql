-- ============================================================================
-- 119 — Grille de livraison commune à toutes les boutiques relais
-- ============================================================================
-- Un seul réglage, par ville : quartiers et prix, créneaux, express, délai, horaires. Posé sur
-- chaque boutique relais à la lecture (services/relay/relayGrid.js) : changé une fois, changé
-- partout. Valeurs données par l'administrateur le 25/12/2026.
-- Doc : architecture/relay-shops.md. Idempotente (ne remplace pas une grille déjà réglée).
-- ============================================================================

INSERT INTO settings_app (key, value, description) VALUES
  ('relay_delivery_grid', '{"Yaoundé":{"ouverture":"08:00","fermeture":"20:00","delai":60,"creneaux":["10:00","12:00","14:00","16:00","18:00","20:00"],"express":5000,"lieux":{"Centre-ville":1000,"Quartier Fouda":1000,"Etoa-Meki":1000,"Etoa-Meki 2":1000,"Olezoa":1000,"Ngoa-Ekellé":1000,"École de Police":1500,"Grand Messa":1500,"Messa":1500,"Tsinga":1500,"Mokolo":1500,"Madagascar":2000,"Cité Verte":1500,"Nkom-Kana":1500,"Elig-Essono":1000,"Mvog-Ada":1000,"Essos":1000,"Nkolmesseng":1000,"Bastos":1500,"Tongolo":1500,"Ngousso 1":1000,"Éleveur":1500,"Nlongkak":1000,"Etoudi":1500,"Messassi":1500,"Olembé":2000,"Borne 12":2000,"Emana":1500,"Nkoleton":1000,"Ekounou":1000,"Kondengui":1000,"Biteng":1000,"Mvog-Mbi":1000,"Ekie":1500,"Emombo":1000,"Nkol-Ndongo":1000,"Odza":2000,"Awae":1000,"Awae Village":1500,"Nomayos":2000,"Nsimalen":2500,"Mfou":2000,"Soa":2000,"Nkoabang":1000,"Fougerole":1500,"Manguier":1500,"Santa Barbara":1500,"Mimboman":1000,"Tropicana":1500,"Mvolyé":1500,"Efoulan":1500,"Obobogo":1500,"Nsam":1500,"Nkolfoulou":1500,"Nkolbikok":1500,"Nsimeyong":1500,"Mvan":1000,"Biyem-Assi":1500,"Mvog-Betsi":1500,"Mendong":2000,"Simbock":1500,"Etoug-Ebé":1500,"Melen":1500,"Nkozoa":1500,"Oyom-Abang":2000,"Nkolbisson":1500,"Damas":1500,"Acacia":1500}}}'::jsonb, 'Grille de livraison des boutiques relais, par ville : lieux et prix, creneaux, express, delai, horaires')
ON CONFLICT (key) DO NOTHING;
