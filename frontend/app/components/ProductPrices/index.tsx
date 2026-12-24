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
  useSyncExternalStore,
} from "react";
import ControlBar from "./controls/ControlBar";
import SortControls from "./controls/SortControls";
import ProductGrid from "./cards/ProductGrid";
import ProductCard from "./cards/ProductCard";
import GroupHeader from "./cards/GroupHeader";
import ProductTypeGroupHeader from "./cards/ProductTypeGroupHeader";
import CardRinkPromo from "../CardRinkPromo";
import NoResults from "../NoResults";
import LocationSearchSignal from "../LocationSearchSignal";
import ScrollToTop from "./shared/ScrollToTop";
import { useProductData } from "./hooks/useProductData";
import { useCurrencyConversion } from "./hooks/useCurrencyConversion";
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
  initialExchangeRate?: number;
  /**
   * Server-rendered sales-volume metrics keyed by product_id. When supplied the
   * volume chips are correct on first paint and no client fetch happens.
   */
  initialVolumeMetrics?: Record<number, VolumeMetricsSummary>;
}

// Quiet period before filter/search changes are written to the URL. Long
// enough that typing a word produces one history write, short enough that a
// copied link is current.
const URL_WRITE_DEBOUNCE_MS = 250;

// Runs while the browser reads the prerendered HTML, before anything after it
// is painted. See [data-url-pending] in globals.css.
const HIDE_UNFILTERED_RESULTS = `if(${JSON.stringify(PRICES_URL_KEYS)}.some(function(k){return this.has(k)},new URLSearchParams(location.search)))document.currentScript.parentElement.setAttribute("data-url-pending","")`;

// Remembers the buttons clicked before React is running. Also inline: nothing
// else runs that early.
const RECORD_EARLY_CLICKS = `(function(root){var clicks=root.earlyClicks=[];root.addEventListener("click",function(e){if(root.earlyClicks)clicks.push(e.target)},true)})(document.currentScript.parentElement)`;

type RootElement = HTMLDivElement & { earlyClicks?: Element[] };

const subscribeToNothing = () => () => {};

/** False on the server and during hydration, true from the next render on. */
function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribeToNothing,
    () => true,
    () => false
  );
}

/**
 * The buttons to click for the visitor. One per group, the last one: nothing
 * reacted, so a second click on "Filters" or "Price" is impatience, not a
 * wish to undo the first.
 */
function takeEarlyClicks(root: RootElement): HTMLElement[] {
  const lastInGroup = new Map<Element | null, HTMLElement>();
  for (const target of root.earlyClicks ?? []) {
    const button = target.closest("button");
    if (button) lastInGroup.set(button.parentElement, button);
  }
  delete root.earlyClicks;
  // A click while React is starting makes it finish at once and then handles
  // that click itself. What came before it in the same group is outdated.
  const current = window.event?.target;
  if (current instanceof Element) {
    lastInGroup.delete(current.closest("button")?.parentElement ?? null);
  }
  return Array.from(lastInGroup.values());
}

/** What the visitor put into the search box and selects, where it differs from `rendered`. */
function readEnteredValues(
  root: HTMLElement,
  rendered: PricesUrlState
): Partial<Pick<PricesUrlState, "gen" | "type" | "q">> {
  const entered: Partial<Pick<PricesUrlState, "gen" | "type" | "q">> = {};
  root
    .querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-url-key]")
    .forEach((control) => {
      const key = control.dataset.urlKey as "gen" | "type" | "q";
      if (control.value !== rendered[key]) entered[key] = control.value;
    });
  return entered;
}

/**
 * Main ProductPrices container component
 * Mobile-first responsive design with modular architecture
 */
export default function ProductPrices({
  initialProducts = [],
  initialExchangeRate,
  initialVolumeMetrics,
}: ProductPricesProps) {
  // "" on the server and during hydration, the real query string afterwards.
  // Reading the URL this way (not through the App Router's search-params
  // hook) keeps the catalog in the prerendered HTML (F012).
  const locationSearch = useLocationSearch();
  const navigationCount = useNavigationCount();
  const hydrated = useHydrated();
  // The prerendered results are for no filters. When the URL has some, React
  // leaves them alone (hidden, see HIDE_UNFILTERED_RESULTS) and replaces them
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
    loading,
    historyLoadingStore,
    ensureHistoryLoaded,
  } = useProductData({ initialProducts });
  const {
    selectedCurrency,
    exchangeRate,
    exchangeRateLoading,
    setSelectedCurrency,
    formatPrice,
  } = useCurrencyConversion(initialExchangeRate, initialUrlState.currency);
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
    currency: selectedCurrency,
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
      setSelectedCurrency(fromUrl.currency);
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
    if (patch.currency !== undefined) setSelectedCurrency(patch.currency);
    urlWriter.schedule(serializePricesState({ ...urlState, ...patch }));
  };

  // The controls are on screen long before React is running on a slow
  // connection. Take over what the visitor did meanwhile, on top of what the
  // URL says. Hydration leaves the values of the search box and the selects
  // alone, but the next render would reset them.
  const rootRef = useRef<RootElement>(null);
  const [, renderAgain] = useReducer((count: number) => count + 1, 0);
  const finishHydration = useEffectEvent(() => {
    const root = rootRef.current;
    if (hydrated || !root) return;
    // Applies the URL before the next paint. It would happen anyway, but only
    // after painting the whole page once more.
    renderAgain();

    const entered = readEnteredValues(root, urlState);
    if (Object.keys(entered).length > 0) {
      const search = getLocationSearch();
      setAppliedUrl({ search, navigationCount });
      updateUrlState({ ...parsePricesQuery(search), ...entered });
      setTyping(false);
    }

    // One task each, so that every handler sees the state the last one left.
    const buttons = takeEarlyClicks(root);
    const clickNext = () => {
      buttons.shift()?.click();
      if (buttons.length > 0) setTimeout(clickNext);
    };
    setTimeout(clickNext);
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

  const filteredAndSortedProducts = useMemo(() => {
    const filtered = filterProducts(products, {
      selectedGeneration,
      selectedProductType,
      searchTerm: filterTerm,
    });
    return sortProducts(filtered, sortKey, sortDirection, volumeMetrics);
  }, [
    products,
    selectedGeneration,
    selectedProductType,
    filterTerm,
    sortKey,
    sortDirection,
    volumeMetrics,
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
              historyLoadingStore={historyLoadingStore}
              unitsSold30d={volumeMetrics[product.id]?.units_sold_30d ?? null}
              selectedCurrency={selectedCurrency}
              exchangeRate={exchangeRate}
              formatPrice={formatPrice}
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
                    historyLoadingStore={historyLoadingStore}
                    unitsSold30d={volumeMetrics[product.id]?.units_sold_30d ?? null}
                    selectedCurrency={selectedCurrency}
                    exchangeRate={exchangeRate}
                    formatPrice={formatPrice}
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
                    historyLoadingStore={historyLoadingStore}
                    unitsSold30d={volumeMetrics[product.id]?.units_sold_30d ?? null}
                    selectedCurrency={selectedCurrency}
                    exchangeRate={exchangeRate}
                    formatPrice={formatPrice}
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
    historyLoadingStore,
    volumeMetrics,
    selectedCurrency,
    exchangeRate,
    formatPrice,
    ensureHistoryLoaded,
    cardHeights,
  ]);

  return (
    <div ref={rootRef} className="p-3 md:p-6 bg-[var(--pf-bg)] min-h-screen">
      {!hydrated && <script dangerouslySetInnerHTML={{ __html: RECORD_EARLY_CLICKS }} />}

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
          selectedCurrency={selectedCurrency}
          exchangeRate={exchangeRate}
          exchangeRateLoading={exchangeRateLoading}
          onCurrencyChange={(currency) => updateUrlState({ currency })}
        />

        {/* Sort Controls */}
        <SortControls
          sortKey={sortKey}
          sortDirection={sortDirection}
          viewMode={viewMode}
          onSortChange={(sort, dir) => updateUrlState({ sort, dir })}
          onViewModeChange={(view) => updateUrlState({ view })}
        />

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
              <script dangerouslySetInnerHTML={{ __html: HIDE_UNFILTERED_RESULTS }} />
            )}

            {/* Results Count */}
            <div className="text-sm text-slate-600">
              Found {filteredAndSortedProducts.length} products
            </div>

            {/* Loading State */}
            {loading && <div className="text-slate-600">Loading products...</div>}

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

            {/* CardRinkTCG Promotional Banner */}
            {!loading && <CardRinkPromo variant="banner" />}
          </div>
        )}
      </div>

      {/* Scroll to Top Button */}
      <ScrollToTop />
    </div>
  );
}
