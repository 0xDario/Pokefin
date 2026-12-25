import IntentLink from "../IntentLink";
import ExpansionTypeBadge from "../ProductPrices/shared/ExpansionTypeBadge";
import ProductImage from "../ProductPrices/shared/ProductImage";
import VariantBadge from "../ProductPrices/shared/VariantBadge";
import type { Product } from "../ProductPrices/types";

export function productTypeName(product: Product): string {
  return product.product_types?.label || product.product_types?.name || "Unknown Type";
}

/** The picture and names of a product: one link to its page. */
export default function MarketProductCell({ product }: { product: Product }) {
  const typeName = productTypeName(product);
  const setName = product.sets?.name || "Unknown Set";

  return (
    <IntentLink
      href={`/product/${product.id}`}
      className="group/link flex items-center gap-2 rounded-lg md:gap-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--pf-pokeblue)]"
    >
      {/* The link is named by the text beside the picture. The narrowest phones
          need that room for the text. */}
      <span aria-hidden="true" className="shrink-0 max-[359px]:hidden">
        <ProductImage
          imageUrl={product.image_url}
          productName=""
          className="h-10 w-10 rounded-lg border border-slate-200 bg-white md:h-14 md:w-14 [&>div]:p-1"
          preferThumbnail
        />
      </span>
      <span className="block min-w-0 wrap-break-word">
        <span className="block text-sm font-semibold text-slate-900 group-hover/link:text-[var(--pf-pokeball)]">
          {typeName}
        </span>
        <span className="block text-xs text-slate-500">{setName}</span>
        <span className="mt-1 flex flex-wrap gap-1">
          <span className="hidden md:inline-flex">
            <ExpansionTypeBadge type={product.sets?.expansion_type} />
          </span>
          {product.variant && <VariantBadge variant={product.variant} />}
        </span>
      </span>
    </IntentLink>
  );
}
