"use client";

import { useEffect } from "react";
import { useLinkStatus } from "next/link";
import { createPortal } from "react-dom";
import ProductSkeleton from "./ProductSkeleton";

/**
 * Covers the page, below the site header, with a product skeleton from the
 * moment its link is clicked until the product page is there. Render it inside
 * the link: that is where Next reports the link's own navigation.
 *
 * Not a loading.tsx in app/product/[id]. Those pages are static, so Next has
 * nothing to show until the whole page has arrived, and then showed the
 * skeleton anyway, for another 0.4 s. It also put the skeleton into the HTML,
 * with the product hidden until JavaScript ran.
 */
export default function ProductLoadingScreen() {
  const { pending } = useLinkStatus();
  return pending ? <Screen /> : null;
}

function Screen() {
  // The page underneath must not move unseen: Back would return the visitor
  // to a place they never were. globals.css has the styles.
  useEffect(() => {
    const root = document.documentElement;
    const hasScrollbar = window.innerWidth > root.clientWidth;
    root.dataset.pfScrollLock = hasScrollbar ? "gutter" : "";
    return () => {
      delete root.dataset.pfScrollLock;
    };
  }, []);

  return createPortal(
    <div
      data-product-loading
      className="pf-loading-screen fixed inset-0 z-40 overflow-hidden bg-[var(--pf-bg)] pt-16"
      // React passes events from here on to the link, which would start over.
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <ProductSkeleton />
    </div>,
    document.body
  );
}
