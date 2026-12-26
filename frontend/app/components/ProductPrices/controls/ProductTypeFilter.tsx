import { useId } from "react";

interface ProductTypeFilterProps {
  selectedProductType: string;
  availableProductTypes: string[];
  onChange: (productType: string) => void;
}

export default function ProductTypeFilter({
  selectedProductType,
  availableProductTypes,
  onChange,
}: ProductTypeFilterProps) {
  const selectId = useId();
  return (
    <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-2 w-full sm:w-auto">
      <label htmlFor={selectId} className="text-xs font-semibold uppercase tracking-wide text-slate-500">
        Product Type
      </label>
      <select
        id={selectId}
        data-url-key="type"
        value={selectedProductType}
        onChange={(e) => onChange(e.target.value)}
        className="w-full sm:w-auto min-h-[40px] px-3 rounded-lg border border-slate-300 bg-white text-sm font-medium text-slate-900 hover:bg-slate-50 transition-colors focus:outline-hidden focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:border-[var(--pf-pokeblue)]"
      >
        <option value="all">All Product Types</option>
        {availableProductTypes.map((productType) => (
          <option key={productType} value={productType}>
            {productType}
          </option>
        ))}
      </select>
    </div>
  );
}
