import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import CardRinkPromo from "../../components/CardRinkPromo";
import IntentLink from "../../components/IntentLink";
import Price from "../../components/Price";
import SignedPercent from "../../components/SignedPercent";
import { ExchangeRateNote, ReturnsCurrencyNote } from "../../components/ProductPrices/controls/CurrencySelector";
import ProductImage from "../../components/ProductPrices/shared/ProductImage";
import ExpansionTypeBadge from "../../components/ProductPrices/shared/ExpansionTypeBadge";
import EraNumberBadge from "../../components/ProductPrices/shared/EraNumberBadge";
import VariantBadge from "../../components/ProductPrices/shared/VariantBadge";
import {
  RETURN_WINDOW_DAYS,
  daysSinceUtcMs,
  getHistoryMetrics,
  getTrackedGrowth,
  perDay,
  rangePoints,
  releaseDateUtcMs,
  toDailyPoints,
} from "../../lib/marketMath";
import {
  getDaysOfSupply,
  getDaysOnSale30d,
  isListingsSnapshotFresh,
  isPriceFresh,
  getPriorUnitsSold30d,
  getPulseMissingReason,
  getPulseSignal,
  getUnitsSoldWindow,
  getVolumeTrendPercent,
  PULSE_SIGNAL_META,
  PulseTone,
} from "../../lib/marketPulse";
import {
  getCachedMarketProductSummaries,
  getCachedProductDetail,
} from "../../lib/serverMarketData";
import { derivedFromPrice, hasCurrentPrice } from "../../lib/priceGuard";
import { formatDateOnly, formatInteger, formatRecordedDate } from "../../lib/format";
import ProductDetailChart from "./ProductDetailChart";
import {
  buildProductJsonLd,
  buildProductMetadata,
  getListingsOffer,
  getProductDisplayName,
  getProductLabel,
  parseProductId,
  PRODUCT_NOT_FOUND_METADATA,
  serializeJsonLd,
} from "./productMeta";

// ISR (review F147). Each product page is rendered on its first request, then
// served from the CDN until the scraper hook (POST /api/revalidate) reports a
// run, or until this daily backstop. After twice this time the copy is no longer
// served at all (PAGE_EXPIRE_SECONDS).
// Must stay a number literal: Next reads segment config statically.
// serverMarketData.ts lowers it: to an hour while REVALIDATE_SECRET is not set,
// and to minutes when a page had to render without some of its data.
export const revalidate = 86400;

/**
 * One product is rendered at build time; any other id is rendered on its first
 * visit and then cached like a prerendered page (dynamicParams defaults to
 * true). Not all of them: that would put some 300 renders into every build.
 *
 * Not none either: Next records at build time how a route may be prefetched
 * (.next/server/prefetch-hints.json), and only for routes it rendered. Without
 * an entry, IntentLink's prefetch fetches the route's outline but never the
 * page. No product (an empty or unreachable catalog) costs only that prefetch.
 */
export async function generateStaticParams(): Promise<Array<{ id: string }>> {
  const products = await getCachedMarketProductSummaries().catch(() => []);
  return products.slice(0, 1).map(({ id }) => ({ id: String(id) }));
}

const PULSE_TONE_CLASSES: Record<PulseTone, string> = {
  gain: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  loss: "bg-rose-50 text-rose-700 ring-rose-200",
  warn: "bg-amber-50 text-amber-800 ring-amber-200",
  neutral: "bg-slate-100 text-slate-700 ring-slate-200",
};

function formatCount(value: number | null): React.ReactNode {
  if (value === null || Number.isNaN(value)) {
    return <span className="text-slate-500">--</span>;
  }
  return (
    <span className="font-semibold text-slate-900 tabular-nums">{formatInteger(value)}</span>
  );
}

function MetricTile({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2.5">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
        {label}
      </div>
      <div className="mt-0.5 text-sm">{children}</div>
    </div>
  );
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const productId = parseProductId(id);
  const detail =
    productId === null ? null : await getCachedProductDetail(productId);
  if (!detail) return PRODUCT_NOT_FOUND_METADATA;
  return buildProductMetadata(detail.product);
}

export default async function ProductPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const productId = parseProductId(id);
  if (productId === null) notFound();

  const detail = await getCachedProductDetail(productId);
  if (!detail) notFound();

  const { product, firstPrice, listings, siblings } = detail;
  // Null means the read failed. The page then says so instead of calling the
  // product one without prices or sales.
  const historyFailed = detail.history === null;
  const history = detail.history ?? [];
  const salesHistory = detail.salesHistory ?? [];

  const setName = product.sets?.name ?? "Unknown Set";
  const setCode = product.sets?.code ?? "N/A";
  const generation = product.sets?.generations?.name ?? "Unknown Generation";
  const label = getProductLabel(product);

  const daysSinceRelease = daysSinceUtcMs(
    releaseDateUtcMs(product.sets?.release_date)
  );
  // usd_price is already null when the newest recorded price is past the
  // staleness tolerance (see loadProductDetail), so this derives nothing
  // from a price the page itself refuses to show.
  // derivedFromPrice has already established there IS a current price, so
  // this only has to decide whether a per-day figure is meaningful.
  const pricePerDay = derivedFromPrice(product, () => {
    const price = product.usd_price as number;
    return perDay(price > 0 ? price : null, daysSinceRelease);
  });

  // Gated like the five return tiles beside it: its end point is the newest
  // history row, the exact value the hero above renders as "--". Max drawdown
  // and volatility are not gated: those describe the recorded series instead
  // of measuring from it to today, the same split 0023 uses.
  const { cagr, maxDrawdown, volatility30d } = getHistoryMetrics(history, firstPrice);
  // With less than a year of prices there is no yearly rate, so this tile
  // shows the plain change and the day it is measured from.
  const growth = derivedFromPrice(product, () => getTrackedGrowth(firstPrice, history));
  const year = rangePoints(toDailyPoints(history), RETURN_WINDOW_DAYS["1Y"]);

  // Market Pulse: sales volume vs price over the trailing 30 days.
  const unitsSold7d = getUnitsSoldWindow(salesHistory, 7);
  const unitsSold30d = getUnitsSoldWindow(salesHistory, 30);
  const unitsSoldPrior30d = getPriorUnitsSold30d(
    salesHistory,
    new Date(),
    product.sets?.release_date
  );
  const volumeTrend = getVolumeTrendPercent(unitsSold30d, unitsSoldPrior30d);
  // A stale snapshot describes a market that no longer exists, so treat it as
  // no data rather than presenting old depth as current (and deriving
  // days-of-supply from it). Mirrors the guard in the volume RPC.
  const supplyIsFresh = isListingsSnapshotFresh(listings?.snapshot_date);
  const activeListings = supplyIsFresh
    ? listings?.active_listings ?? null
    : null;
  const unitsOnMarket = supplyIsFresh
    ? listings?.total_quantity_available ?? null
    : null;
  const daysOfSupply = getDaysOfSupply(
    unitsOnMarket,
    unitsSold30d,
    getDaysOnSale30d(salesHistory, product.sets?.release_date)
  );
  const priceReturn30d = product.returns?.["1M"] ?? null;
  const pulseSignal = getPulseSignal(priceReturn30d, volumeTrend);
  const pulseMeta = pulseSignal ? PULSE_SIGNAL_META[pulseSignal] : null;
  // With either input missing there is no basis for a verdict, so say which.
  const pulseMissing = getPulseMissingReason({
    hasPrice: hasCurrentPrice(product),
    priceReturn30d,
    salesHistory: detail.salesHistory,
    unitsSold30d,
    unitsSoldPrior30d,
    releaseDate: product.sets?.release_date,
  });

  // Same gate as the JSON-LD offers: current price and a listings snapshot at
  // most 3 days old. Null hides the line below and omits `offers`.
  const listingsOffer = getListingsOffer(product, listings);

  return (
    <main className="p-3 md:p-6">
      {/* Product JSON-LD. Escaped by serializeJsonLd; data, not executable script. */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: serializeJsonLd(buildProductJsonLd(product, listings)),
        }}
      />

      {/* Breadcrumb */}
      <nav className="mb-4 text-sm text-slate-500">
        <Link href="/market" className="hover:text-[var(--pf-pokeball)]">
          Market View
        </Link>
        <span className="mx-2 text-slate-300">/</span>
        <span className="text-slate-700">{setName}</span>
      </nav>

      {/* Hero */}
      <div className="grid gap-6 md:grid-cols-[300px_1fr]">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <ProductImage
            imageUrl={product.image_url}
            productName={getProductDisplayName(product)}
            className="w-full h-72"
            priority
          />
        </div>

        <div className="flex flex-col">
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--pf-pokeball)]">
            {generation}
          </p>
          <h1 className="mt-1 text-2xl md:text-3xl font-extrabold tracking-tight text-slate-900">
            {label}
          </h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1.5">
            <span className="text-sm font-medium text-slate-700">{setName}</span>
            <span className="text-xs font-mono text-slate-600">{setCode}</span>
            <EraNumberBadge eraNumber={product.sets?.era_number} />
            <ExpansionTypeBadge type={product.sets?.expansion_type} />
            {product.variant && <VariantBadge variant={product.variant} />}
          </div>

          <div className="mt-4">
            <span className="text-3xl md:text-4xl font-extrabold tracking-tight text-slate-900 tabular-nums">
              <Price usd={product.usd_price} />
            </span>
          </div>
          {/* A withheld price leaves a bare "--", which reads as a rendering
              fault. Say why, and when the product was last priced — the same
              reason the listings guard keeps its snapshot date. */}
          {!hasCurrentPrice(product) && (
            <p className="mt-1 text-xs text-slate-500">
              {isPriceFresh(product.price_recorded_at)
                ? // Recorded recently, so it is not old: the scraper stored it and
                  // then could not update the product. Its next run repairs that.
                  "The latest price is still being checked. It should be back within a few hours."
                : product.price_recorded_at
                ? `No current price, last recorded ${formatRecordedDate(
                    product.price_recorded_at
                  )}`
                : product.price_recorded_at === null
                ? "No current price: this product has never been priced"
                : "No current price"}
            </p>
          )}

          <div className="mt-3">
            <ExchangeRateNote />
          </div>

          <div className="mt-4 grid grid-cols-2 sm:grid-cols-3 gap-2">
            <MetricTile label="Release Date">
              <span className="font-semibold text-slate-900">
                {formatDateOnly(product.sets?.release_date)}
              </span>
            </MetricTile>
            <MetricTile label="Days Since Release">
              <span className="font-semibold text-slate-900 tabular-nums">
                {daysSinceRelease ?? "--"}
              </span>
            </MetricTile>
            <MetricTile label="Price / Day">
              <span className="font-semibold text-slate-900 tabular-nums">
                <Price usd={pricePerDay} />
              </span>
            </MetricTile>
          </div>

          {product.url && (
            <a
              href={product.url}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-4 inline-flex w-fit items-center rounded-lg bg-[var(--pf-pokeblue)] hover:bg-[var(--pf-pokeblue-strong)] text-white px-4 py-2 text-sm font-semibold transition-colors shadow-sm"
            >
              View on TCGplayer →
            </a>
          )}
        </div>
      </div>

      {/* Return metrics */}
      <section className="mt-6 rounded-xl border border-slate-200 bg-white p-4 md:p-5 shadow-sm">
        <h2 className="text-sm font-semibold text-slate-900 mb-3">Return Metrics</h2>
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2">
          <MetricTile label="7D">
            <SignedPercent value={product.returns?.["7D"]} className="font-bold" />
          </MetricTile>
          <MetricTile label="1M">
            <SignedPercent value={product.returns?.["1M"]} className="font-bold" />
          </MetricTile>
          <MetricTile label="3M">
            <SignedPercent value={product.returns?.["3M"]} className="font-bold" />
          </MetricTile>
          <MetricTile label="6M">
            <SignedPercent value={product.returns?.["6M"]} className="font-bold" />
          </MetricTile>
          <MetricTile label="1Y">
            <SignedPercent value={product.returns?.["1Y"]} className="font-bold" />
          </MetricTile>
          {growth && growth.cagr === null ? (
            <MetricTile label={`Since ${formatDateOnly(growth.since)}`}>
              <SignedPercent value={growth.changePercent} className="font-bold" />
            </MetricTile>
          ) : (
            <MetricTile label="CAGR">
              <SignedPercent value={derivedFromPrice(product, () => cagr)} className="font-bold" />
            </MetricTile>
          )}
          <MetricTile
            label={
              year.fromStart || year.points.length === 0
                ? "Max Drawdown 1Y"
                : `Max Drawdown since ${formatDateOnly(year.points[0].dateKey)}`
            }
          >
            <SignedPercent value={maxDrawdown === null ? null : -maxDrawdown} className="font-bold" />
          </MetricTile>
          <MetricTile label="Volatility 30D (annualised)">
            {volatility30d === null ? (
              <span className="text-slate-500">--</span>
            ) : (
              <span translate="no" className="font-bold tabular-nums text-slate-900">
                {`${volatility30d.toFixed(2)}%`}
              </span>
            )}
          </MetricTile>
        </div>
        {historyFailed && (
          <p className="mt-3 text-xs text-slate-600">
            Growth, drawdown and volatility could not be loaded. Try again in a few minutes.
          </p>
        )}
        <p className="mt-3 text-xs text-slate-500">
          {growth?.cagr != null && (
            <span>{`CAGR is the yearly growth since ${formatDateOnly(growth.since)}, the first recorded price. `}</span>
          )}
          <span>
            Volatility is annualised: the standard deviation of daily price
            changes over the last 30 priced days, times the square root of 365.
            Volatility on the Set Analytics page is the daily figure.
          </span>{" "}
          <ReturnsCurrencyNote />
        </p>
      </section>

      {/* Market Pulse */}
      <section className="mt-6 rounded-xl border border-slate-200 bg-white p-4 md:p-5 shadow-sm">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold text-slate-900">Market Pulse</h2>
          <span
            className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold ring-1 ring-inset ${
              pulseMeta
                ? PULSE_TONE_CLASSES[pulseMeta.tone]
                : PULSE_TONE_CLASSES.neutral
            }`}
          >
            {pulseMeta?.label ?? "No signal"}
          </span>
          <span className="text-xs text-slate-500">{pulseMeta?.description ?? pulseMissing}</span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
          <MetricTile label="Units sold (7d)">{formatCount(unitsSold7d)}</MetricTile>
          <MetricTile label="Units sold (30d)">{formatCount(unitsSold30d)}</MetricTile>
          <MetricTile label="Volume trend">
            <SignedPercent value={volumeTrend} className="font-bold" />
          </MetricTile>
          <MetricTile label="Active listings">
            {formatCount(activeListings)}
          </MetricTile>
          <MetricTile label="Units on market">
            {formatCount(unitsOnMarket)}
          </MetricTile>
          <MetricTile label="Days of supply">
            {daysOfSupply !== null ? (
              <span className="font-semibold text-slate-900 tabular-nums">
                {daysOfSupply.toFixed(1)}
              </span>
            ) : (
              <span className="text-slate-500">--</span>
            )}
          </MetricTile>
        </div>
        {listingsOffer && (
          <p className="mt-3 text-xs text-slate-500">
            Cheapest TCGplayer listing once shipping is counted:{" "}
            <span className="font-semibold text-slate-700 tabular-nums">
              <Price usd={listingsOffer.lowPrice} showUsd />
            </span>{" "}
            <span>
              {`plus any shipping, across ${formatInteger(listingsOffer.offerCount)} ${
                listingsOffer.offerCount === 1 ? "listing" : "listings"
              }.`}
            </span>
          </p>
        )}
      </section>

      {/* Price chart */}
      <section className="mt-6 rounded-xl border border-slate-200 bg-white p-4 md:p-5 shadow-sm print:break-inside-avoid">
        <ProductDetailChart
          productId={product.id}
          history={detail.history}
          releaseDate={product.sets?.release_date}
          salesHistory={salesHistory}
          returns={product.returns}
          maxDrawdown1Y={maxDrawdown}
          priceWithheld={!hasCurrentPrice(product)}
        />
      </section>

      {/* Siblings */}
      {siblings.length > 0 && (
        <section className="mt-6">
          <h2 className="text-sm font-semibold text-slate-900 mb-3">
            {`Other products in ${setName}`}
          </h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
            {siblings.map((sib) => (
              <IntentLink
                key={sib.id}
                href={`/product/${sib.id}`}
                className="group rounded-lg border border-slate-200 bg-white p-3 shadow-sm hover:shadow-md hover:border-slate-300 transition-all print:break-inside-avoid"
              >
                <ProductImage
                  imageUrl={sib.image_url}
                  productName={getProductDisplayName(sib)}
                  className="w-full h-28"
                  preferThumbnail
                />
                <div className="mt-2 text-xs font-semibold text-slate-900 leading-tight group-hover:text-[var(--pf-pokeball)] transition-colors line-clamp-2">
                  {getProductLabel(sib)}
                </div>
                {sib.variant && (
                  <div className="mt-1">
                    <VariantBadge variant={sib.variant} />
                  </div>
                )}
                <div className="mt-1 text-sm font-bold text-slate-900 tabular-nums">
                  <Price usd={sib.usd_price} />
                </div>
              </IntentLink>
            ))}
          </div>
        </section>
      )}

      <CardRinkPromo />
    </main>
  );
}
