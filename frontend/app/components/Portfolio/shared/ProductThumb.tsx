import ProductImage from "../../ProductPrices/shared/ProductImage";

/**
 * The small picture beside a product's name, which says what it shows. Loads
 * the small file, and only when it comes near the screen.
 */
export default function ProductThumb({ imageUrl, className }: { imageUrl?: string | null; className: string }) {
  if (!imageUrl) {
    return (
      <span aria-hidden="true" className={`flex shrink-0 items-center justify-center rounded bg-slate-200 ${className}`}>
        <svg className="h-1/2 w-1/2 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
        </svg>
      </span>
    );
  }
  return (
    <span aria-hidden="true" className="block shrink-0">
      {/* No padding, and no size for its "Loading…": there is no room for either. */}
      <ProductImage
        // It remembers that a small file was missing.
        key={imageUrl}
        imageUrl={imageUrl}
        productName=""
        preferThumbnail
        className={`overflow-hidden rounded text-[0px] [&>div]:p-0 ${className}`}
      />
    </span>
  );
}
