-- Objects that exist in production but in no file under migrations/
-- (README.md, "Database"). Copied from production on 2026-12-24.
-- WP21's 0000_baseline.sql will replace this file.
ALTER TABLE public.products ADD COLUMN active boolean NOT NULL DEFAULT true;

CREATE OR REPLACE FUNCTION public.update_updated_at() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  NEW.updated_at = timezone('utc'::text, now());
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.handle_updated_at() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  NEW.updated_at = timezone('utc'::text, now());
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.handle_new_profile_portfolio() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  INSERT INTO public.portfolios (user_id, name) VALUES (NEW.id, 'My Portfolio');
  RETURN NEW;
END;
$$;

-- Only its name matters: 0007 pins its search_path.
CREATE OR REPLACE FUNCTION public.get_price_history_deduplicated(bigint[], text) RETURNS void
LANGUAGE sql AS $$ SELECT $$;

CREATE TRIGGER holdings_updated_at BEFORE UPDATE ON public.portfolio_holdings
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();
CREATE TRIGGER portfolios_updated_at BEFORE UPDATE ON public.portfolios
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();
CREATE TRIGGER on_profile_updated BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();
CREATE TRIGGER on_profile_created_create_portfolio AFTER INSERT ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_profile_portfolio();

-- A stale backup table that 0012 revokes privileges on.
CREATE TABLE public.product_price_history_backup_20260128 (id bigint);
