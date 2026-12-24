"use client";

import { Suspense, useDeferredValue, useEffect, useMemo, useState } from "react";
import ControlBar from "./controls/ControlBar";
import SortControls from "./controls/SortControls";
import ProductGrid from "./cards/ProductGrid";
import ProductCard from "./cards/ProductCard";
import GroupHeader from "./cards/GroupHeader";
import ProductTypeGroupHeader from "./cards/ProductTypeGroupHeader";
import CardRinkPromo from "../CardRinkPromo";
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
import {
  PRICES_URL_KEYS,
  PricesUrlState,
  parsePricesQuery,
  serializePricesState,
} from "./utils/urlState";
import {
  createDebouncedSearchWriter,
  useLocationSearch,
} from "../../lib/locationSearch";
import {
  ChartTimeframe,
  Product,
  ProductVolumeMetrics,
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
  initialVolumeMetrics?: Record<number, ProductVolumeMetrics>;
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
  initialExchangeRate,
  initialVolumeMetrics,
}: ProductPricesProps) {
  // "" on the server and during hydration, the real query string afterwards.
  // Reading the URL this way (not through the App Router's search-params
  // hook) keeps the catalog in the prerendered HTML (F012).
  const locationSearch = useLocationSearch();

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
    loadingProductIds,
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

  // URL -> state (F054). When the query string changes and no longer
  // describes the current state, the URL wins: the header "Prices" link,
  // back/forward, and the first render after hydration all land here. Our own
  // debounced writes land here too, but they describe the current state, so
  // nothing is reset. This is React's "adjust state during render" pattern
  // (same as useProductData's initialProducts latch): React discards this
  // render and retries immediately, with no commit and no effect.
  const [appliedSearch, setAppliedSearch] = useState(locationSearch);
  if (appliedSearch !== locationSearch) {
    setAppliedSearch(locationSearch);
    const fromUrl = parsePricesQuery(locationSearch);
    if (serializePricesState(fromUrl) !== serializePricesState(urlState)) {
      setSelectedGeneration(fromUrl.gen);
      setSelectedProductType(fromUrl.type);
      setSearchTerm(fromUrl.q);
      setSortKey(fromUrl.sort);
      setSortDirection(fromUrl.dir);
      setViewMode(fromUrl.view);
      setChartTimeframe(fromUrl.chart);
      setSelectedCurrency(fromUrl.currency);
    }
  }

  // State -> URL (F016). Written from event handlers only, debounced, with
  // history.replaceState: no App Router navigation, so no RSC refetch of the
  // catalog per keystroke. Never written on mount or on a URL -> state reseed.
  const [urlWriter] = useState(() =>
    createDebouncedSearchWriter(PRICES_URL_KEYS, URL_WRITE_DEBOUNCE_MS)
  );
  useEffect(() => urlWriter.cancel, [urlWriter]);

  const updateUrlState = (patch: Partial<PricesUrlState>) => {
    if (patch.gen !== undefined) setSelectedGeneration(patch.gen);
    if (patch.type !== undefined) setSelectedProductType(patch.type);
    if (patch.q !== undefined) setSearchTerm(patch.q);
    if (patch.sort !== undefined) setSortKey(patch.sort);
    if (patch.dir !== undefined) setSortDirection(patch.dir);
    if (patch.view !== undefined) setViewMode(patch.view);
    if (patch.chart !== undefined) setChartTimeframe(patch.chart);
    if (patch.currency !== undefined) setSelectedCurrency(patch.currency);
    urlWriter.schedule(serializePricesState({ ...urlState, ...patch }));
  };

  // The search box renders `searchTerm` (urgent, every keystroke paints
  // immediately); filtering, grouping and the card lists key off the deferred
  // copy and render at transition priority, like MarketView.tsx.
  const deferredSearchTerm = useDeferredValue(searchTerm);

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
      searchTerm: deferredSearchTerm,
    });
    return sortProducts(filtered, sortKey, sortDirection, volumeMetrics);
  }, [
    products,
    selectedGeneration,
    selectedProductType,
    deferredSearchTerm,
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
              historyLoading={loadingProductIds.includes(product.id)}
              unitsSold30d={volumeMetrics[product.id]?.units_sold_30d ?? null}
              selectedCurrency={selectedCurrency}
              exchangeRate={exchangeRate}
              formatPrice={formatPrice}
              onLoadChart={ensureHistoryLoaded}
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
                    historyLoading={loadingProductIds.includes(product.id)}
                    unitsSold30d={volumeMetrics[product.id]?.units_sold_30d ?? null}
                    selectedCurrency={selectedCurrency}
                    exchangeRate={exchangeRate}
                    formatPrice={formatPrice}
                    onLoadChart={ensureHistoryLoaded}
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
                    historyLoading={loadingProductIds.includes(product.id)}
                    unitsSold30d={volumeMetrics[product.id]?.units_sold_30d ?? null}
                    selectedCurrency={selectedCurrency}
                    exchangeRate={exchangeRate}
                    formatPrice={formatPrice}
                    onLoadChart={ensureHistoryLoaded}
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
    loadingProductIds,
    volumeMetrics,
    selectedCurrency,
    exchangeRate,
    formatPrice,
    ensureHistoryLoaded,
  ]);

  return (
    <div className="p-3 md:p-6 bg-[var(--pf-bg)] min-h-screen">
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

        {/* Results Count */}
        <div className="text-sm text-slate-600">
          Found {filteredAndSortedProducts.length} products
        </div>

        {/* Loading State */}
        {loading && <div className="text-slate-600">Loading products...</div>}

        {cardList}

        {/* CardRinkTCG Promotional Banner */}
        {!loading && <CardRinkPromo variant="banner" />}
      </div>

      {/* Scroll to Top Button */}
      <ScrollToTop />
    </div>
  );
}
