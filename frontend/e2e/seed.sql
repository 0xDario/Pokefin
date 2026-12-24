-- Reference data for the browser tests: one set, four priced products.
INSERT INTO public.generations (name) VALUES ('Scarlet & Violet');
INSERT INTO public.sets (generation_id, code, name, release_date, expansion_type)
  VALUES (1, 'DRI', 'Destined Rivals', '2025-05-30', 'Main Series');
INSERT INTO public.product_types (name, label) VALUES
  ('booster_box', 'Booster Box'), ('etb', 'Elite Trainer Box'), ('premium_collection', 'Premium Collection'),
  ('booster_pack', 'Booster Pack');
INSERT INTO public.products (set_id, product_type_id, usd_price, url, variant) VALUES
  (1, 1, 540, 'https://example.com/1', NULL),
  (1, 2, 180, 'https://example.com/2', NULL),
  (1, 3, 60, 'https://example.com/3', 'Kangaskhan'),
  (1, 4, 10, 'https://example.com/4', NULL);
INSERT INTO public.product_price_history (product_id, usd_price, recorded_at)
  SELECT p.id, p.usd_price, (now() AT TIME ZONE 'utc')::date - d + interval '4 hours'
  FROM public.products p, generate_series(0, 40) d;
-- As the scraper stores it: the bank's calendar date, at midnight and without a zone.
INSERT INTO public.exchange_rates (usd_to_cad, recorded_at)
  VALUES (1.38, (now() AT TIME ZONE 'utc')::date);
