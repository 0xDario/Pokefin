import type { Metadata } from "next";
import NotFoundPanel from "../../components/NotFoundPanel";
import { PRODUCT_NOT_FOUND_METADATA } from "./productMeta";

// When notFound() is thrown before the response streams, Next builds the
// 404's <head> from the layouts plus this export and skips the page's
// generateMetadata (resolve-metadata.js collectMetadata, errorConvention).
export const metadata: Metadata = PRODUCT_NOT_FOUND_METADATA;

export default function ProductNotFound() {
  return (
    <NotFoundPanel
      title="We don't track that product"
      message="This product is not in the Pokéfin catalog. It may have been removed, or the link may be wrong."
    />
  );
}
