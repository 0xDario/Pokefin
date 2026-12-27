"use client";

import { useMemo, useRef } from "react";
import GroupHeader from "../ProductPrices/cards/GroupHeader";
import ProductCard from "../ProductPrices/cards/ProductCard";
import { useCardHeights } from "../ProductPrices/hooks/useCardHeights";
import { useProductData } from "../ProductPrices/hooks/useProductData";
import { useVolumeMetrics } from "../ProductPrices/hooks/useVolumeMetrics";
import SalesFiguresNotice from "../ProductPrices/shared/SalesFiguresNotice";
import { groupProductsBySet } from "../ProductPrices/utils/filtering";
import { Product, VolumeMetricsSummary } from "../ProductPrices/types";
import ScrollRow from "./ScrollRow";

interface RecentlyReleasedProps {
  initialProducts: Product[];
  initialVolumeMetrics?: Record<number, VolumeMetricsSummary> | null;
}

export default function RecentlyReleased({
  initialProducts,
  initialVolumeMetrics,
}: RecentlyReleasedProps) {
  const { volumeMetrics, volumeFailure } = useVolumeMetrics(initialVolumeMetrics);
  const { priceHistory, historyDays, historyLoadingStore, ensureHistoryLoaded } =
    useProductData({ initialProducts });

  const grouped = useMemo(
    () => groupProductsBySet(initialProducts),
    [initialProducts]
  );

  const rootRef = useRef<HTMLDivElement>(null);
  const cardHeights = useCardHeights(rootRef);

  return (
    <div ref={rootRef} className="space-y-6">
      <SalesFiguresNotice failure={volumeFailure} />
      {Array.from(grouped.entries()).map(([setName, setProducts]) => (
        <div key={setName}>
          <GroupHeader
            setName={setName}
            setCode={setProducts[0]?.sets?.code || "N/A"}
            eraNumber={setProducts[0]?.sets?.era_number}
            generation={setProducts[0]?.sets?.generations?.name || "Unknown"}
            expansionType={setProducts[0]?.sets?.expansion_type}
            releaseDate={setProducts[0]?.sets?.release_date || ""}
          />
          <ScrollRow name={setName} className="flex gap-4 overflow-x-auto pb-2 -mx-1 px-1">
            {setProducts.map((product) => (
              <div key={product.id} className="w-[260px] flex-shrink-0">
                <ProductCard
                  product={product}
                  viewMode="flat"
                  chartTimeframe="3M"
                  history={priceHistory[product.id]}
                  historyDays={historyDays[product.id]}
                  historyLoadingStore={historyLoadingStore}
                  onLoadChart={ensureHistoryLoaded}
                  cardHeights={cardHeights}
                  page="home"
                  unitsSold30d={
                    volumeMetrics[product.id]?.units_sold_30d ?? null
                  }
                />
              </div>
            ))}
          </ScrollRow>
        </div>
      ))}
    </div>
  );
}
