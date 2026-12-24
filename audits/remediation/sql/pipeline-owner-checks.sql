-- Owner checks that go with the scraper update of December 2026.
-- Run in the Supabase SQL editor, one block at a time, nothing selected.
-- Blocks 1 to 3 only read. Block 4 is a template: fill it in first.


-- 1. Before migration 0030: rows it would refuse. Expect no rows.
--    A listed products row: set its usd_price to NULL, the scraper refills it.
--    A listed product_price_history row: check it, then delete it by id.
SELECT 'products' AS tbl, id, usd_price FROM public.products
 WHERE usd_price IS NOT NULL AND (usd_price <= 0 OR usd_price >= 1000000)
UNION ALL
SELECT 'product_price_history', id, usd_price FROM public.product_price_history
 WHERE usd_price >= 1000000;


-- 2. Products whose "current" price was probably months old. One TCGplayer
--    answer gives both the price and the daily sales, so a price that kept
--    being recorded while the daily sales stopped came from an old weekly
--    bucket. The updated scraper stops recording these; 14 days later the site
--    shows "--" for them. No action needed, this only tells you which ones.
SELECT p.id, s.name AS set_name, t.label AS product_type, p.variant, p.usd_price,
       price.newest AS price_recorded, sales.newest AS newest_daily_sales, p.url
  FROM public.products p
  JOIN public.sets s ON s.id = p.set_id
  JOIN public.product_types t ON t.id = p.product_type_id
  JOIN LATERAL (SELECT max(h.recorded_at)::date AS newest
                  FROM public.product_price_history h
                 WHERE h.product_id = p.id) price ON true
  LEFT JOIN LATERAL (SELECT max(d.bucket_date) AS newest
                       FROM public.product_sales_history d
                      WHERE d.product_id = p.id AND d.granularity = 'day') sales ON true
 WHERE p.active
   AND price.newest >= current_date - 2
   AND (sales.newest IS NULL OR sales.newest < current_date - 3)
 ORDER BY p.id;


-- 3. Different products that carry the same name on the site. On 2026-12-24:
--    344 and 369 (Destined Rivals Premium Collection), 358 and 360 (Lost
--    Origin Ultra-Premium Collection). The url column shows which is which.
SELECT s.name AS set_name, t.label AS product_type, p.variant, p.id, p.usd_price, p.url
  FROM public.products p
  JOIN public.sets s ON s.id = p.set_id
  JOIN public.product_types t ON t.id = p.product_type_id
 WHERE p.active
   AND EXISTS (SELECT 1 FROM public.products o
                WHERE o.active AND o.id <> p.id
                  AND o.set_id = p.set_id AND o.product_type_id = p.product_type_id
                  AND coalesce(o.variant, '') = coalesce(p.variant, ''))
 ORDER BY 1, 2, p.id;


-- 4. Name them apart, then stop it from happening again. Replace each <...>
--    with what the TCGplayer page calls the product, for example the Pokemon
--    on the box. The index can only be created once block 3 returns no rows.
-- UPDATE public.products SET variant = '<...>' WHERE id = 344;
-- UPDATE public.products SET variant = '<...>' WHERE id = 369;
-- UPDATE public.products SET variant = '<...>' WHERE id = 358;
-- UPDATE public.products SET variant = '<...>' WHERE id = 360;
-- CREATE UNIQUE INDEX IF NOT EXISTS products_one_name_per_product_uidx
--   ON public.products (set_id, product_type_id, (coalesce(variant, '')))
--   WHERE active;
