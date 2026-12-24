/** @jest-environment node */
import { renderToString } from "react-dom/server";
import ProductImage from "../shared/ProductImage";

const SRC = "https://abc.supabase.co/storage/v1/object/public/products/42.jpg";

function imgTag(html: string): string {
  const match = html.match(/<img[^>]*>/);
  if (!match) throw new Error(`no <img> in ${html}`);
  return match[0];
}

describe("ProductImage server markup (review F069)", () => {
  it("priority: visible, eager, high priority and preloaded", () => {
    const html = renderToString(
      <ProductImage imageUrl={SRC} productName="Hero" priority />
    );
    const img = imgTag(html);
    expect(html).toMatch(/<link[^>]*rel="preload"[^>]*as="image"/);
    expect(html).toContain(`href="${SRC}"`);
    expect(img).toMatch(/fetchpriority="high"/i);
    expect(img).not.toMatch(/loading="lazy"/);
    expect(img).toContain("opacity-100");
    expect(img).not.toContain("opacity-0");
    expect(html).not.toContain("Loading...");
    // Grey until its bytes arrive, so the box isn't blank on a slow connection.
    expect(img).toContain("from-slate-200");
  });

  it("default: lazy, hidden behind the pulse until onLoad, not preloaded", () => {
    const html = renderToString(<ProductImage imageUrl={SRC} productName="Card" />);
    const img = imgTag(html);
    expect(img).toContain('loading="lazy"');
    expect(img).toContain("opacity-0");
    expect(img).not.toMatch(/fetchpriority/i);
    expect(html).toContain("Loading...");
    expect(html).not.toMatch(/rel="preload"/);
  });

  it("preferThumbnail renders the _thumb.webp derivative", () => {
    const html = renderToString(
      <ProductImage imageUrl={SRC} productName="Sibling" preferThumbnail />
    );
    expect(imgTag(html)).toContain(
      'src="https://abc.supabase.co/storage/v1/object/public/products/42_thumb.webp"'
    );
  });
});
