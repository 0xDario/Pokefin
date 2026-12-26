"use client";

import {
  Suspense,
  useDeferredValue,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import ControlBar from "./controls/ControlBar";
import { ReturnsCurrencyNote } from "./controls/CurrencySelector";
import SortControls from "./controls/SortControls";
import ProductGrid from "./cards/ProductGrid";
import ProductCard from "./cards/ProductCard";
import GroupHeader from "./cards/GroupHeader";
import ProductTypeGroupHeader from "./cards/ProductTypeGroupHeader";
import NoResults from "../NoResults";
import LocationSearchSignal from "../LocationSearchSignal";
import { EarlyClickRecorder, replayEarlyClicks, useHydrated } from "../EarlyClicks";
import ScrollToTop from "./shared/ScrollToTop";
import { useProductData } from "./hooks/useProductData";
import { useLegacyCurrencyParam } from "./hooks/useLegacyCurrencyParam";
import { useVolumeMetrics } from "./hooks/useVolumeMetrics";
import {
  filterProducts,
  getAvailableGenerations,
  getAvailableProductTypes,
  groupProductsBySet,
  groupProductsByType,
} from "./utils/filtering";
import { sortProducts } from "./utils/sorting";
import { getCardHeights, rememberCardHeights } from "./utils/cardHeights";
import {
  PRICES_URL_DEFAULTS,
  PRICES_URL_KEYS,
  PricesUrlState,
  hasPricesQuery,
  parsePricesQuery,
  serializePricesState,
} from "./utils/urlState";
import {
  createDebouncedSearchWriter,
  getLocationSearch,
  useLocationSearch,
  useNavigationCount,
  watchLinkClicks,
} from "../../lib/locationSearch";
import { hideUnfilteredResults, readEnteredValues } from "../../lib/prerenderedControls";
import {
  ChartTimeframe,
  Product,
  VolumeMetricsSummary,
  SortBy,
  SortDirection,
  ViewMode,
} from "./types";

interface ProductPricesProps {
  initialProducts?: Product[];
  /**
   * Server-rendered sales-volume metrics keyed by product_id. When supplied the
   * volume chips are correct on first paint and no client fetch happens.
   */
  initialVolumeMetrics?: Record<number, VolumeMetricsSummary>;
}

// Longer than the pause between two keystrokes, so that a screen reader is
// told the count of the finished word and not one for every letter.
const COUNT_ANNOUNCEMENT_DELAY_MS = 800;

/** Says how many products the filters leave. An empty result has its own message. */
function CountAnnouncement({ count }: { count: number }) {
  const [text, setText] = useState("");
  const announcedRef = useRef(count);
  useEffect(() => {
    const timer = setTimeout(() => {
      if (announcedRef.current === count) return;
      announcedRef.current = count;
      setText(count === 0 ? "" : `${count} ${count === 1 ? "product" : "products"} found`);
    }, COUNT_ANNOUNCEMENT_DELAY_MS);
    return () => clearTimeout(timer);
  }, [count]);
  return (
    <p role="status" className="sr-only">
      {text}
    </p>
  );
}

// Quiet period before filter/search changes are written to the URL. Long
// enough that typing a word produces one history write, short enough that a
// copied link is current.
const URL_WRITE_DEBOUNCE_MS = 250;

/**
 * Main ProductPrices container component
 * Mobile-first responsive design with modular architecture
 */
export default function ProductPrices({
  initialProducts = [],
  initialVolumeMetrics,
}: ProductPricesProps) {
  // "" on the server and during hydration, the real query string afterwards.
  // Reading the URL this way (not through the App Router's search-params
  // hook) keeps the catalog in the prerendered HTML (F012).
  const locationSearch = useLocationSearch();
  const navigationCount = useNavigationCount();
  const hydrated = useHydrated();
  // The prerendered results are for no filters. When the URL has some, React
  // leaves them alone (hidden, see hideUnfilteredResults) and replaces them
  // with the right ones, instead of first waking up every card of the catalog.
  const skipPrerenderedResults =
    !hydrated && typeof window !== "undefined" && hasPricesQuery(window.location.search);

  // First-render seed. During hydration locationSearch is "", so this is the
  // defaults: exactly what the server rendered. The URL's values are applied
  // by the "URL -> state" block below on the render right after hydration.
  // On a client-side mount it is the URL at render time.
  const [initialUrlState] = useState(() => parsePricesQuery(locationSearch));

  // View state (declared first so we can pass chartTimeframe to useProductData)
  const [chartTimeframe, setChartTimeframe] = useState<ChartTimeframe>(initialUrlState.chart);

  const {
    products,
    priceHistory,
    historyDays,
    loading,
    historyLoadingStore,
    ensureHistoryLoaded,
  } = useProductData({ initialProducts });
  useLegacyCurrencyParam(locationSearch);
  // Resolved once here rather than per card: ~300 cards would otherwise each own
  // a useState/useEffect whose resolution re-renders through ProductCard's memo.
  const volumeMetrics = useVolumeMetrics(initialVolumeMetrics);

  // Filter state
  const [selectedGeneration, setSelectedGeneration] = useState(initialUrlState.gen);
  const [selectedProductType, setSelectedProductType] = useState(initialUrlState.type);
  const [searchTerm, setSearchTerm] = useState(initialUrlState.q);

  // View state
  const [sortKey, setSortKey] = useState<SortBy>(initialUrlState.sort);
  const [sortDirection, setSortDirection] = useState<SortDirection>(initialUrlState.dir);
  const [viewMode, setViewMode] = useState<ViewMode>(initialUrlState.view);

  const urlState: PricesUrlState = {
    gen: selectedGeneration,
    type: selectedProductType,
    q: searchTerm,
    sort: sortKey,
    dir: sortDirection,
    view: viewMode,
    chart: chartTimeframe,
  };

  // Whether the search text comes from the keyboard. If not (it came from the
  // URL), there is no typing to keep smooth, and the old results must go now.
  const [typing, setTyping] = useState(false);

  // URL -> state (F054). When the visitor navigates or the query string
  // changes, and the URL no longer describes the current state, the URL wins:
  // the header "Prices" link, back/forward, and the first render after
  // hydration all land here. Our own debounced writes land here too, but they
  // describe the current state, so nothing is reset. This is React's "adjust
  // state during render" pattern (same as useProductData's initialProducts
  // latch): React discards this render and retries immediately, with no commit
  // and no effect.
  const [appliedUrl, setAppliedUrl] = useState({ search: locationSearch, navigationCount });
  if (appliedUrl.search !== locationSearch || appliedUrl.navigationCount !== navigationCount) {
    setAppliedUrl({ search: locationSearch, navigationCount });
    const fromUrl = parsePricesQuery(locationSearch);
    if (serializePricesState(fromUrl) !== serializePricesState(urlState)) {
      setSelectedGeneration(fromUrl.gen);
      setSelectedProductType(fromUrl.type);
      setSearchTerm(fromUrl.q);
      setTyping(false);
      setSortKey(fromUrl.sort);
      setSortDirection(fromUrl.dir);
      setViewMode(fromUrl.view);
      setChartTimeframe(fromUrl.chart);
    }
  }

  // State -> URL (F016). Written for changes by the visitor only,
  // debounced, with history.replaceState: no App Router navigation, so no RSC
  // refetch of the catalog per keystroke. Never written on a URL -> state reseed.
  const [urlWriter] = useState(() =>
    createDebouncedSearchWriter(PRICES_URL_KEYS, URL_WRITE_DEBOUNCE_MS)
  );
  useEffect(() => urlWriter.cancel, [urlWriter]);
  useEffect(() => watchLinkClicks(urlWriter), [urlWriter]);

  const updateUrlState = (patch: Partial<PricesUrlState>) => {
    if (patch.gen !== undefined) setSelectedGeneration(patch.gen);
    if (patch.type !== undefined) setSelectedProductType(patch.type);
    if (patch.q !== undefined) {
      setSearchTerm(patch.q);
      setTyping(true);
    }
    if (patch.sort !== undefined) setSortKey(patch.sort);
    if (patch.dir !== undefined) setSortDirection(patch.dir);
    if (patch.view !== undefined) setViewMode(patch.view);
    if (patch.chart !== undefined) setChartTimeframe(patch.chart);
    urlWriter.schedule(serializePricesState({ ...urlState, ...patch }));
  };

  // The controls are on screen long before React is running on a slow
  // connection. Take over what the visitor did meanwhile, on top of what the
  // URL says. Hydration leaves the values of the search box and the selects
  // alone, but the next render would reset them.
  const rootRef = useRef<HTMLDivElement>(null);
  const [, renderAgain] = useReducer((count: number) => count + 1, 0);
  const finishHydration = useEffectEvent(() => {
    const root = rootRef.current;
    if (hydrated || !root) return;
    // Applies the URL before the next paint. It would happen anyway, but only
    // after painting the whole page once more.
    renderAgain();

    const entered = readEnteredValues<"gen" | "type" | "q">(root, urlState);
    if (Object.keys(entered).length > 0) {
      const search = getLocationSearch();
      setAppliedUrl({ search, navigationCount });
      updateUrlState({ ...parsePricesQuery(search), ...entered });
      setTyping(false);
    }

    replayEarlyClicks(root);
  });
  useLayoutEffect(() => finishHydration(), []);

  // Back from a product: the cards take the height they had, so the scroll
  // position the browser restores shows the same cards. No longer true once
  // the page has another width.
  const [cardHeights, setCardHeights] = useState(getCardHeights);
  useLayoutEffect(() => {
    const root = rootRef.current;
    // Phones also resize when their address bar slides away; same heights then.
    const onResize = () => setCardHeights(getCardHeights);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      if (root) rememberCardHeights(root);
    };
  }, []);

  // The search box renders `searchTerm` (urgent, every keystroke paints
  // immediately); filtering, grouping and the card lists key off the deferred
  // copy and render at transition priority, like MarketView.tsx.
  const deferredSearchTerm = useDeferredValue(searchTerm);
  const filterTerm = typing ? deferredSearchTerm : searchTerm;

  // Derived data
  const availableGenerations = useMemo(
    () => getAvailableGenerations(products),
    [products]
  );
  const availableProductTypes = useMemo(
    () => getAvailableProductTypes(products),
    [products]
  );

  // Only a sort by change depends on it, so another chart range does not sort
  // the cards again.
  const changeTimeframe = sortKey === "change" ? chartTimeframe : undefined;
  const filteredAndSortedProducts = useMemo(() => {
    const filtered = filterProducts(products, {
      selectedGeneration,
      selectedProductType,
      searchTerm: filterTerm,
    });
    return sortProducts(filtered, sortKey, sortDirection, volumeMetrics, changeTimeframe);
  }, [
    products,
    selectedGeneration,
    selectedProductType,
    filterTerm,
    sortKey,
    sortDirection,
    volumeMetrics,
    changeTimeframe,
  ]);

  const groupedProducts = useMemo(() => {
    return groupProductsBySet(filteredAndSortedProducts);
  }, [filteredAndSortedProducts]);
  const groupedProductsByType = useMemo(() => {
    return groupProductsByType(filteredAndSortedProducts);
  }, [filteredAndSortedProducts]);

  // The ~300 cards are the expensive part of this component. Building them in
  // a useMemo keyed on the deferred-derived lists means the urgent keystroke
  // render reuses the exact same element objects and React skips the grid.
  const cardList = useMemo(() => {
    if (loading) return null;

    if (viewMode === "flat") {
      return (
        <ProductGrid>
          {filteredAndSortedProducts.map((product) => (
            <ProductCard
              key={product.id}
              product={product}
              viewMode="flat"
              chartTimeframe={chartTimeframe}
              history={priceHistory[product.id]}
              historyDays={historyDays[product.id]}
              historyLoadingStore={historyLoadingStore}
              unitsSold30d={volumeMetrics[product.id]?.units_sold_30d ?? null}
              onLoadChart={ensureHistoryLoaded}
              cardHeights={cardHeights}
            />
          ))}
        </ProductGrid>
      );
    }

    if (viewMode === "grouped") {
      return (
        <div className="space-y-8">
          {Array.from(groupedProducts.entries()).map(([setName, setProducts]) => (
            <div key={setName}>
              <GroupHeader
                setName={setName}
                setCode={setProducts[0]?.sets?.code || "N/A"}
                eraNumber={setProducts[0]?.sets?.era_number}
                generation={setProducts[0]?.sets?.generations?.name || "Unknown"}
                expansionType={setProducts[0]?.sets?.expansion_type}
                releaseDate={setProducts[0]?.sets?.release_date || ""}
              />

              <ProductGrid>
                {setProducts.map((product) => (
                  <ProductCard
                    key={product.id}
                    product={product}
                    viewMode="grouped"
                    chartTimeframe={chartTimeframe}
                    history={priceHistory[product.id]}
                    historyDays={historyDays[product.id]}
                    historyLoadingStore={historyLoadingStore}
                    unitsSold30d={volumeMetrics[product.id]?.units_sold_30d ?? null}
                    onLoadChart={ensureHistoryLoaded}
                    cardHeights={cardHeights}
                  />
                ))}
              </ProductGrid>
            </div>
          ))}
        </div>
      );
    }

    return (
      <div className="space-y-8">
        {Array.from(groupedProductsByType.entries()).map(
          ([productType, typeProducts]) => (
            <div key={productType}>
              <ProductTypeGroupHeader
                productType={productType}
                productCount={typeProducts.length}
                setCount={new Set(typeProducts.map((product) => product.sets?.name)).size}
              />

              <ProductGrid>
                {typeProducts.map((product) => (
                  <ProductCard
                    key={product.id}
                    product={product}
                    viewMode="grouped"
                    showSetAsPrimary
                    chartTimeframe={chartTimeframe}
                    history={priceHistory[product.id]}
                    historyDays={historyDays[product.id]}
                    historyLoadingStore={historyLoadingStore}
                    unitsSold30d={volumeMetrics[product.id]?.units_sold_30d ?? null}
                    onLoadChart={ensureHistoryLoaded}
                    cardHeights={cardHeights}
                  />
                ))}
              </ProductGrid>
            </div>
          )
        )}
      </div>
    );
  }, [
    loading,
    viewMode,
    filteredAndSortedProducts,
    groupedProducts,
    groupedProductsByType,
    chartTimeframe,
    priceHistory,
    historyDays,
    historyLoadingStore,
    volumeMetrics,
    ensureHistoryLoaded,
    cardHeights,
  ]);

  return (
    <div ref={rootRef} className="p-3 md:p-6 bg-[var(--pf-bg)] min-h-screen">
      <EarlyClickRecorder />

      {/* Re-announces the URL after App Router navigations. Its own boundary:
          it reads the App Router's search params, which must not bail the
          catalog out of the static HTML. */}
      <Suspense fallback={null}>
        <LocationSearchSignal />
      </Suspense>

      <div className="space-y-4 md:space-y-6">
        {/* Control Bar */}
        <ControlBar
          selectedGeneration={selectedGeneration}
          availableGenerations={availableGenerations}
          onGenerationChange={(gen) => updateUrlState({ gen })}
          selectedProductType={selectedProductType}
          availableProductTypes={availableProductTypes}
          onProductTypeChange={(type) => updateUrlState({ type })}
          searchTerm={searchTerm}
          onSearchChange={(q) => updateUrlState({ q })}
          chartTimeframe={chartTimeframe}
          onChartTimeframeChange={(chart) => updateUrlState({ chart })}
        />

        {/* Sort Controls */}
        <SortControls
          sortKey={sortKey}
          sortDirection={sortDirection}
          viewMode={viewMode}
          chartTimeframe={chartTimeframe}
          onSortChange={(sort, dir) => updateUrlState({ sort, dir })}
          onViewModeChange={(view) => updateUrlState({ view })}
        />

        {/* Outside the results, which are replaced once after hydration. */}
        <CountAnnouncement count={filteredAndSortedProducts.length} />

        {skipPrerenderedResults ? (
          // Same element as below, so React takes over the prerendered one
          // without looking inside. The key replaces it on the next render.
          <div
            key="prerendered"
            suppressHydrationWarning
            dangerouslySetInnerHTML={{ __html: "" }}
          />
        ) : (
          <div key="results" className="space-y-4 md:space-y-6">
            {!hydrated && (
              <script dangerouslySetInnerHTML={{ __html: hideUnfilteredResults(PRICES_URL_KEYS) }} />
            )}

            {/* Results Count */}
            {products.length > 0 && (
              <div className="text-sm text-slate-600">
                {`Found ${filteredAndSortedProducts.length} ${
                  filteredAndSortedProducts.length === 1 ? "product" : "products"
                }`}
              </div>
            )}

            <p className="-mt-3 text-xs text-slate-500 md:-mt-5">
              <ReturnsCurrencyNote />
            </p>

            {/* Loading State */}
            {loading && <div className="text-slate-600">Loading products…</div>}

            {!loading && products.length === 0 && (
              <p role="alert" className="text-sm text-slate-600">
                We could not load the products. Please reload the page in a minute.
              </p>
            )}

            {/* Zero results (F093). Only when the catalog itself is non-empty:
                an empty catalog is an outage, not a search with no matches. */}
            {!loading && products.length > 0 && filteredAndSortedProducts.length === 0 && (
              <NoResults
                query={filterTerm.trim()}
                onClearFilters={() =>
                  updateUrlState({
                    gen: PRICES_URL_DEFAULTS.gen,
                    type: PRICES_URL_DEFAULTS.type,
                    q: PRICES_URL_DEFAULTS.q,
                  })
                }
              />
            )}

            {cardList}
          </div>
        )}
      </div>

      {/* Scroll to Top Button */}
      <ScrollToTop />
    </div>
  );
}
