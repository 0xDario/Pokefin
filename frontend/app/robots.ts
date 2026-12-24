import type { MetadataRoute } from "next";
import { absoluteUrl } from "./lib/site";

export default function robots(): MetadataRoute.Robots {
  // Vercel sets VERCEL_ENV at build time. Preview deployments must never be
  // indexed; production and local builds (VERCEL_ENV unset) get the real file.
  if (process.env.VERCEL_ENV && process.env.VERCEL_ENV !== "production") {
    return { rules: { userAgent: "*", disallow: "/" } };
  }
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      // /auth/* is NOT disallowed: those pages carry a noindex meta tag, and
      // a crawler that is blocked from fetching them never sees it.
      disallow: ["/api/", "/account", "/portfolio"],
    },
    sitemap: absoluteUrl("/sitemap.xml"),
  };
}
