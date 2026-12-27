"use client";

import { type CSSProperties, memo, useEffect, useMemo, useRef, useState } from "react";
import IntentLink from "../../IntentLink";
import Price from "../../Price";
import ProductImage from "../shared/ProductImage";
import ExpansionTypeBadge from "../shared/ExpansionTypeBadge";
import EraNumberBadge from "../shared/EraNumberBadge";
import VariantBadge from "../shared/VariantBadge";
import ReturnMetrics from "../shared/ReturnMetrics";
import LazyPriceChart from "../shared/LazyPriceChart";
import MiniSparkline from "../../MarketView/MiniSparkline";
import {
  Product,
  PriceHistoryEntry,
  ProductReturnMetrics,
  ChartTimeframe,
  ViewMode,
} from "../types";
import {
  type HistoryLoadingStore,
  useHasHistoryFailed,
  useIsHistoryLoading,
} from "../hooks/historyLoadingStore";
import { formatDateOnly, formatInteger, formatRecordedDate, formatTimestamp } from "../../../lib/format";
import { getDaysForTimeframe } from "../../../lib/marketData";
import { rangePoints, releaseDateUtcMs, toDailyPoints } from "../../../lib/marketMath";
import { hasCurrentPrice } from "../../../lib/priceGuard";
import type { CardHeights } from "../utils/cardHeights";
import { type CardPage, isChartOpen, rememberChart } from "../utils/openCharts";

interface ProductCardProps {
  product: Product;
  viewMode: ViewMode;
  showSetAsPrimary?: boolean;
  chartTimeframe: ChartTimeframe;
  history?: PriceHistoryEntry[];
  /**
   * How many days `history` was loaded for. Fewer than the picked range while
   * that one is on its way or failed, more after a longer one was picked. Left
   * out, `history` is taken to be enough.
   */
  historyDays?: number;
  /**
   * Per-product loading flags from useProductData. The card subscribes to its
   * own id, so another card's load never re-renders this one. Omitted (tests,
   * static callers) means "never loading".
   */
  historyLoadingStore?: HistoryLoadingStore;
  /**
   * Trailing 30-day units sold, resolved by the parent so this memo()'d card
   * stays a pure function of its props. null means "no data" (chip hidden).
   */
  unitsSold30d?: number | null;
  onLoadChart: (productId: number, timeframe: ChartTimeframe) => void;
  /** Heights from an earlier visit to the page, for the time this card is off screen. */
  cardHeights?: CardHeights;
  /** The page that opens this card's chart again when the visitor comes back to it. */
  page?: CardPage;
}

// Color the card's left edge by the return over the picked range, like the
// sparkline, so the catalog scans like a finance dashboard. Neutral (zero or
// missing) gets no accent.
function getAccentClass(rangeReturn: number | null | undefined): string {
  if (rangeReturn === null || rangeReturn === undefined || Number.isNaN(rangeReturn)) {
    return "border-l-4 border-l-transparent";
  }
  if (rangeReturn > 0) return "border-l-4 border-l-[var(--pf-gain)]";
  if (rangeReturn < 0) return "border-l-4 border-l-[var(--pf-loss)]";
  return "border-l-4 border-l-transparent";
}

// The picture fills its corner of the card, and the card cuts off whatever is
// drawn outside it, like the browser's own focus ring. An outline inside the
// link would be hidden under the picture, so the ring is a frame on top of it.
const PICTURE_FOCUS_RING =
  "relative focus-visible:outline-hidden focus-visible:after:absolute focus-visible:after:inset-0 focus-visible:after:border-2 focus-visible:after:border-[var(--pf-pokeblue)]";

// Quiet slate chip showing trailing 30-day sales volume. Hidden entirely
// when volume metrics for the product are missing or null.
function VolumeChip({ unitsSold30d }: { unitsSold30d: number | null }) {
  if (unitsSold30d === null) return null;

  return (
    <span className="inline-flex w-fit items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-600 ring-1 ring-slate-200 tabular-nums">
      {`${formatInteger(unitsSold30d)} sold/30d`}
    </span>
  );
}

// A withheld price renders as a bare "--", which reads as a rendering fault.
// Say why and when it was last priced, as /product/[id] does. An undefined date
// means the lookup could not tell, so the note then claims nothing about it.
function StalePriceNote({ product }: { product: Product }) {
  if (hasCurrentPrice(product)) return null;
  const recordedAt = product.price_recorded_at;
  return (
    <p className="mt-1 text-[11px] text-slate-500">
      {recordedAt
        ? `No current price, last recorded ${formatRecordedDate(recordedAt)}`
        : recordedAt === null
        ? "No current price yet"
        : "No current price"}
    </p>
  );
}

// Always rendered so the card never grows when history arrives (F071):
// invisible (the box is kept) and disabled until there is something to show.
// While the picked range is loading it says so and does nothing, but is not
// disabled: that would drop the keyboard focus after "Load chart again".
function FullChartToggle({
  productName,
  available,
  loading,
  failed,
  open,
  onToggle,
  onRetry,
}: {
  productName: string;
  available: boolean;
  loading: boolean;
  failed: boolean;
  open: boolean;
  onToggle: () => void;
  onRetry: () => void;
}) {
  const label = failed
    ? "Load chart again"
    : loading
    ? "Loading chart…"
    : available && open
    ? "Hide chart"
    : "Show full chart";
  const hidden = !failed && !loading && !available;

  return (
    <button
      type="button"
      onClick={failed ? onRetry : loading ? undefined : onToggle}
      disabled={hidden}
      aria-disabled={loading || undefined}
      aria-label={`${label}: ${productName}`}
      className={`rounded-md border border-slate-200 px-3 py-1.5 text-xs font-semibold transition-colors print:hidden ${
        loading ? "cursor-default text-slate-400" : "text-slate-700 hover:bg-slate-50 hover:border-slate-300"
      } ${hidden ? "invisible" : ""}`}
    >
      {label}
    </button>
  );
}

/**
 * The opened chart. While another range is loading, the old chart stays in
 * place unseen: the card keeps its height, and nobody reads the figures of one
 * range under the name of another.
 */
function FullChart({
  productName,
  history,
  range,
  loading,
  releaseDate,
  returns,
  priceWithheld,
  onDrawn,
}: {
  productName: string;
  history: PriceHistoryEntry[];
  range: ChartTimeframe;
  loading: boolean;
  releaseDate?: string;
  returns?: ProductReturnMetrics | null;
  priceWithheld: boolean;
  onDrawn: () => void;
}) {
  return (
    <div role="group" aria-label={productName} className="relative">
      <div className={loading ? "invisible" : undefined}>
        <LazyPriceChart
          data={history}
          range={range}
          releaseDate={releaseDate}
          returns={returns}
          priceWithheld={priceWithheld}
          onDrawn={onDrawn}
        />
      </div>
      {loading && (
        <div className="absolute inset-0 animate-pulse rounded-md border border-slate-200 bg-slate-100" />
      )}
    </div>
  );
}

// MiniSparkline draws its pulsing placeholder for any history it cannot make a
// line of. On a card that placeholder means "loading", so what will not come
// gets another answer. `prices` are those of the picked range, undefined until
// that range is here.
function CardSparkline({
  product,
  prices,
  failed,
}: {
  product: Product;
  prices?: readonly number[];
  failed: boolean;
}) {
  if (prices === undefined ? !failed : prices.length > 1) {
    return <MiniSparkline prices={prices} />;
  }
  let text = "Chart did not load";
  if (prices?.length === 1) {
    text = "Only one price in this range";
  } else if (prices) {
    // null: it never had a price. A priced product leaves the date out.
    text = product.price_recorded_at === null ? "No chart yet" : "No prices in this range";
  }
  return (
    <span className="flex h-10 w-24 items-center text-[11px] leading-tight text-slate-500">
      {text}
    </span>
  );
}

const RANGES_LONGEST_FIRST: ChartTimeframe[] = ["1Y", "6M", "3M", "1M", "7D"];

const ProductCard = memo(function ProductCard({
  product,
  viewMode,
  showSetAsPrimary = false,
  chartTimeframe,
  history,
  historyDays = Infinity,
  historyLoadingStore,
  unitsSold30d = null,
  onLoadChart,
  cardHeights,
  page,
}: ProductCardProps) {
  const [showFullChart, setShowFullChart] = useState(() => page !== undefined && isChartOpen(page, product.id));
  const [isChartDrawn, setIsChartDrawn] = useState(false);
  const toggleFullChart = () => {
    setShowFullChart(!showFullChart);
    if (page) rememberChart(page, product.id, !showFullChart);
  };
  const cardRef = useRef<HTMLDivElement>(null);
  // Latest timeframe for the observer callback, so the observer is created
  // once per card instead of being rebuilt on every timeframe change (F015).
  const chartTimeframeRef = useRef(chartTimeframe);
  // Whether the card is within 200px of the viewport right now. Not latched:
  // a timeframe change refetches only cards near the viewport; the rest
  // refetch when they next scroll in (F070).
  const isNearViewportRef = useRef(false);
  const requestRunning = useIsHistoryLoading(historyLoadingStore, product.id);
  const requestFailed = useHasHistoryFailed(historyLoadingStore, product.id);

  // What the card says about its chart is about the picked range only. A
  // request for another range, or a shorter history, says nothing about it.
  const rangeDays = getDaysForTimeframe(chartTimeframe);
  const rangeLoaded = history !== undefined && historyDays >= rangeDays;
  const historyFailed = requestFailed && !rangeLoaded;
  // A shorter history means that the picked range is about to be asked for.
  const historyLoading =
    !rangeLoaded && !historyFailed && (requestRunning || history !== undefined);
  const rangePrices = useMemo((): number[] | undefined => {
    if (!rangeLoaded) return undefined;
    const { points, fromStart } = rangePoints(toDailyPoints(history), rangeDays);
    // Only the price from before the range: nothing was recorded in it.
    if (fromStart && points.length === 1) return [];
    return points.map((point) => point.price);
  }, [history, rangeLoaded, rangeDays]);
  // One press is enough for every card that failed: they failed together, and
  // the requests go out together.
  const retryHistory = () => {
    for (const id of historyLoadingStore?.getFailedIds() ?? []) onLoadChart(id, chartTimeframe);
  };

  const setName = product.sets?.name || "Unknown Set";
  const productType = product.product_types?.label || product.product_types?.name || "Unknown Type";
  const productName = `${setName} ${productType}${product.variant ? ` (${product.variant})` : ""}`;
  const generation = product.sets?.generations?.name || "Unknown Generation";
  const setCode = product.sets?.code || "N/A";
  const eraNumber = product.sets?.era_number ?? null;
  // Null when none is announced.
  const releaseDate =
    releaseDateUtcMs(product.sets?.release_date) === null ? null : formatDateOnly(product.sets?.release_date);

  const accentClass = getAccentClass(product.returns?.[chartTimeframe]);

  // The same product has another height in each layout.
  const layout = viewMode === "flat" ? "flat" : showSetAsPrimary ? "type" : "set";
  const heightKey = `${page === "home" ? "home" : layout}:${product.id}`;
  const knownHeight = cardHeights?.get(heightKey);
  const heightStyle =
    knownHeight === undefined
      ? undefined
      : ({
          "--pf-card-height": `${knownHeight}px`,
          // A chart that is still open from the last visit takes a moment to
          // come back. The cards below keep their place until then, and no
          // longer: in another range the chart has another height.
          minHeight: showFullChart && !isChartDrawn && !historyFailed ? knownHeight : undefined,
        } as CSSProperties);

  // Load history when the card comes near the viewport. Re-entering the
  // viewport calls again on purpose: after a timeframe change, off-screen
  // cards pick up the new range here. When the range is already loaded,
  // ensureHistoryLoaded returns the cache with no request and no state update.
  useEffect(() => {
    const node = cardRef.current;
    if (!node) return;

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        isNearViewportRef.current = entry.isIntersecting;
        if (entry.isIntersecting) {
          onLoadChart(product.id, chartTimeframeRef.current);
        }
      },
      { rootMargin: "200px 0px" }
    );
    observer.observe(node);

    return () => observer.disconnect();
  }, [product.id, onLoadChart]);

  // Timeframe change: refetch only if the user can currently see this card.
  // The old code refetched every card ever seen, up to ~306 at once (F070).
  useEffect(() => {
    chartTimeframeRef.current = chartTimeframe;
    if (isNearViewportRef.current) {
      onLoadChart(product.id, chartTimeframe);
    }
  }, [chartTimeframe, product.id, onLoadChart]);

  useEffect(() => {
    if (showFullChart) {
      onLoadChart(product.id, chartTimeframe);
    }
  }, [showFullChart, product.id, chartTimeframe, onLoadChart]);

  // The unseen chart keeps the range it was loaded for. Under a longer one it
  // gets the "Only 93d of data" warning, and another height.
  const drawnRange = rangeLoaded
    ? chartTimeframe
    : RANGES_LONGEST_FIRST.find((range) => getDaysForTimeframe(range) <= historyDays) ??
      chartTimeframe;
  // An open chart stays open in a range without prices, and says so itself.
  const chartAvailable =
    rangePrices !== undefined && (rangePrices.length > 1 || showFullChart);
  const fullChart = showFullChart && history && !historyFailed && (
    <FullChart
      productName={productName}
      history={history}
      range={drawnRange}
      loading={historyLoading}
      releaseDate={product.sets?.release_date}
      returns={product.returns}
      priceWithheld={!hasCurrentPrice(product)}
      onDrawn={() => setIsChartDrawn(true)}
    />
  );

  if (viewMode === "flat") {
    // Only the flat card shows it, so only the flat card pays for it (F072).
    // Fixed zone with its label: identical on the server and in every browser.
    const lastUpdated = formatTimestamp(product.last_updated);

    return (
      <div
        ref={cardRef}
        data-height-key={heightKey}
        style={heightStyle}
        className={`pf-card-flat bg-white rounded-xl ring-1 ring-slate-200 shadow-sm hover:shadow-md hover:ring-slate-300 transition-all overflow-hidden ${accentClass}`}
      >
        <IntentLink href={`/product/${product.id}`} className={`block ${PICTURE_FOCUS_RING}`}>
          <ProductImage
            imageUrl={product.image_url}
            productName={`${setName} ${productType}`}
            className="w-full h-40 sm:h-48"
            preferThumbnail
          />
        </IntentLink>

        <div className="p-4 md:p-5">
          <div className="mb-3">
            <IntentLink
              href={`/product/${product.id}`}
              className="inline-block text-lg md:text-xl font-bold text-slate-900 leading-tight hover:text-[var(--pf-pokeball)] transition-colors"
            >
              <h2>{setName}</h2>
            </IntentLink>
            <div className="flex flex-wrap items-center gap-1.5">
              <EraNumberBadge eraNumber={eraNumber} />
              <ExpansionTypeBadge type={product.sets?.expansion_type} />
            </div>

            <h3 className="text-sm md:text-base font-medium text-slate-700 mt-1.5 leading-tight">
              {productType}
            </h3>
            {product.variant && <VariantBadge variant={product.variant} />}

            <p className="text-[11px] text-slate-500 mt-1.5 space-y-0.5">
              <span className="block">{generation}</span>
              <span className="block">Set: {setCode}</span>
              {releaseDate && <span className="block">Release: {releaseDate}</span>}
            </p>
          </div>

          <div className="flex items-center justify-between gap-2 mb-1">
            <p className="text-2xl md:text-3xl font-extrabold text-slate-900 tracking-tight tabular-nums">
              <Price usd={product.usd_price} />
            </p>
            <CardSparkline product={product} prices={rangePrices} failed={historyFailed} />
          </div>
          <StalePriceNote product={product} />

          <ReturnMetrics
            chartTimeframe={chartTimeframe}
            returnMetrics={product.returns}
            history={history}
            usdPrice={product.usd_price}
            layout="vertical"
          />

          {unitsSold30d !== null && (
            <div className="mt-2">
              <VolumeChip unitsSold30d={unitsSold30d} />
            </div>
          )}

          <div className="mt-3 space-y-2">
            <FullChartToggle
              productName={productName}
              available={chartAvailable}
              loading={historyLoading}
              failed={historyFailed}
              open={showFullChart}
              onToggle={toggleFullChart}
              onRetry={retryHistory}
            />

            {fullChart}
          </div>

          <a
            href={product.url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`View on TCGplayer: ${productName}`}
            className="inline-block text-sm font-semibold text-[var(--pf-pokeblue)] hover:text-[var(--pf-pokeblue-strong)] hover:underline mt-2"
          >
            View on TCGplayer →
          </a>

          <p className="text-xs text-slate-500 mt-2">
            Updated: {lastUpdated}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={cardRef}
      data-height-key={heightKey}
      style={heightStyle}
      className={`pf-card-grouped ${showSetAsPrimary ? "pf-card-by-type" : ""} bg-white rounded-lg ring-1 ring-slate-200 shadow-sm hover:shadow-md hover:ring-slate-300 transition-all ${accentClass}`}
    >
      <div className="flex flex-col sm:flex-row">
        <IntentLink href={`/product/${product.id}`} className={`block flex-shrink-0 ${PICTURE_FOCUS_RING}`}>
          <ProductImage
            imageUrl={product.image_url}
            productName={`${setName} ${productType}`}
            className="w-full h-48 sm:w-32 sm:h-32"
            preferThumbnail
          />
        </IntentLink>

        {/* The price goes beside the name only when this column has room for
            both. That depends on the column, not the screen: three cards at
            1440px are each narrower than one card at 700px. */}
        <div className="@container min-w-0 flex-1 p-3 md:p-4">
          <div className="flex flex-col @sm:flex-row @sm:justify-between gap-2">
            <div className="min-w-0 flex-1">
              {showSetAsPrimary ? (
                <>
                  <IntentLink
                    href={`/product/${product.id}`}
                    className="inline-block text-sm md:text-base font-semibold text-slate-900 leading-tight hover:text-[var(--pf-pokeball)] transition-colors"
                  >
                    <h3>{setName}</h3>
                  </IntentLink>
                  <EraNumberBadge eraNumber={eraNumber} className="ml-1.5 align-middle" />
                  <p className="text-xs md:text-sm text-slate-700 mt-1">
                    {productType}
                  </p>
                  {product.variant && <VariantBadge variant={product.variant} />}
                  <p className="text-[11px] text-slate-500 mt-1">
                    {[generation, setCode, releaseDate].filter(Boolean).join(" • ")}
                  </p>
                </>
              ) : (
                <>
                  <IntentLink
                    href={`/product/${product.id}`}
                    className="inline-block text-sm md:text-base font-semibold text-slate-900 leading-tight hover:text-[var(--pf-pokeball)] transition-colors"
                  >
                    <h3>{productType}</h3>
                  </IntentLink>
                  {product.variant && <VariantBadge variant={product.variant} />}
                  <p className="text-[11px] text-slate-500 mt-1">{generation}</p>
                </>
              )}
            </div>

            <div className="text-left @sm:text-right @sm:ml-2">
              <div className="flex flex-wrap items-center gap-x-3 @sm:justify-end">
                <CardSparkline product={product} prices={rangePrices} failed={historyFailed} />
                {/* Sized by the column too: "US$11,850.00" is wider than one of
                    three cards on a 1024px screen, and wider still in the fallback
                    font, before the web font has loaded. */}
                <p className="text-[clamp(1rem,13.5cqi,1.25rem)] leading-7 md:text-[clamp(1rem,13.5cqi,1.5rem)] md:leading-8 font-bold text-slate-900 tracking-tight tabular-nums">
                  <Price usd={product.usd_price} />
                </p>
              </div>
              <StalePriceNote product={product} />

              <ReturnMetrics
                chartTimeframe={chartTimeframe}
                returnMetrics={product.returns}
                history={history}
                usdPrice={product.usd_price}
                layout="horizontal"
                className="text-[10px] md:text-xs mt-1"
              />

              {unitsSold30d !== null && (
                <div className="mt-1 flex @sm:justify-end">
                  <VolumeChip unitsSold30d={unitsSold30d} />
                </div>
              )}
            </div>
          </div>

          <div className="mt-3">
            <FullChartToggle
              productName={productName}
              available={chartAvailable}
              loading={historyLoading}
              failed={historyFailed}
              open={showFullChart}
              onToggle={toggleFullChart}
              onRetry={retryHistory}
            />
          </div>

          <a
            href={product.url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`View on TCGplayer: ${productName}`}
            className="text-xs font-semibold text-[var(--pf-pokeblue)] hover:text-[var(--pf-pokeblue-strong)] hover:underline mt-2 inline-block"
          >
            View on TCGplayer →
          </a>
        </div>
      </div>

      {/* Across the whole card: beside the picture there is no room to read it. */}
      {fullChart && <div className="px-3 pb-3 md:px-4 md:pb-4">{fullChart}</div>}
    </div>
  );
});

export default ProductCard;
