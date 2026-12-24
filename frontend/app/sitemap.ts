import type { MetadataRoute } from "next";
import { getCachedMarketProductSummaries } from "./lib/serverMarketData";
import { parseRecordedAt } from "./lib/format";
import { absoluteUrl } from "./lib/site";

// Regenerated at most daily. Must stay a number literal (read statically).
export const revalidate = 86400;

type ChangeFrequency = NonNullable<MetadataRoute.Sitemap[number]["changeFrequency"]>;

// Public, indexable pages only. /stats redirects to /analytics; /portfolio,
// /account and /auth/* are private or noindex.
const STATIC_ROUTES: Array<{ path: string; changeFrequency: ChangeFrequency; priority: number }> = [
  { path: "/", changeFrequency: "daily", priority: 1 },
  { path: "/prices", changeFrequency: "daily", priority: 0.9 },
  { path: "/market", changeFrequency: "daily", priority: 0.8 },
  { path: "/analytics", changeFrequency: "daily", priority: 0.6 },
  { path: "/box-calculator", changeFrequency: "weekly", priority: 0.5 },
  { path: "/compare", changeFrequency: "monthly", priority: 0.3 },
  { path: "/privacy", changeFrequency: "yearly", priority: 0.1 },
];

function toDate(value: string | null | undefined): Date | undefined {
  const date = parseRecordedAt(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  // Not caught on purpose: fetchMarketProductSummaries only throws when both
  // the RPC and its fallback failed. At build that fails the build exactly as
  // the home page would; during a background regeneration Next keeps serving
  // the previous sitemap instead of caching one without products.
  const products = await getCachedMarketProductSummaries();

  const staticEntries: MetadataRoute.Sitemap = STATIC_ROUTES.map((route) => ({
    url: absoluteUrl(route.path),
    changeFrequency: route.changeFrequency,
    priority: route.priority,
  }));

  const productEntries: MetadataRoute.Sitemap = products
    .filter((product) => Number.isSafeInteger(product.id) && product.id > 0)
    .map((product) => ({
      url: absoluteUrl(`/product/${product.id}`),
      lastModified: toDate(product.price_recorded_at ?? product.last_updated),
      changeFrequency: "daily" as const,
      priority: 0.7,
    }));

  return [...staticEntries, ...productEntries];
}
