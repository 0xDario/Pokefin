import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { AuthProvider } from "./context/AuthContext";
import { CurrencyProvider } from "./context/CurrencyContext";
import UploadPrivacy from "./compare/UploadPrivacy";
import Header from "./components/Header";
import Footer from "./components/Footer";
import SecondClickGuard from "./components/SecondClickGuard";
import TranslationGuard from "./components/TranslationGuard";
import EmptyPageRescue from "./components/EmptyPageRescue";
import CancelledLoadRescue from "./components/CancelledLoadRescue";
import FreshFigures from "./components/FreshFigures";
import { getCachedExchangeRate } from "./lib/serverMarketData";
import { OG_LOCALE, PUBLIC_ORIGIN, SITE_NAME } from "./lib/site";
import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next"

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

// preload: false - next/font would otherwise emit a high-priority <link
// rel="preload"> for the mono subset on EVERY route, but only a handful of
// components (e.g. GroupHeader on / and /prices) render monospace glyphs.
// The family is still available through --font-geist-mono; the browser fetches
// it on demand when a rule that uses it actually matches an element.
const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  preload: false,
});

export const metadata: Metadata = {
  // Resolves every relative URL below (canonical, og:url, images) against the
  // real public origin. Without it Next falls back to http://localhost:3000.
  metadataBase: new URL(PUBLIC_ORIGIN),
  title: {
    default: "Pokéfin: Pokémon Sealed Product Price Tracker",
    // Child pages set a bare title ("Sealed Product Prices") and get the
    // suffix from here. Never hand-write "· Pokéfin" in a page title.
    template: `%s · ${SITE_NAME}`,
  },
  description:
    "Get up-to-date Pokémon sealed product prices, updated daily from TCGplayer. Track the latest market trends and values for Pokémon TCG sealed items.",
  applicationName: SITE_NAME,
  // "./" resolves against each request's own pathname, so every page is its
  // own canonical (/prices -> https://.../prices, query string dropped).
  // A bare "/" here would be inherited by every page and mark all of them as
  // duplicates of the home page.
  alternates: { canonical: "./" },
  // No title or description here on purpose: Next then fills og:title and
  // og:description from each page's own title and description. The image
  // comes from app/opengraph-image.tsx.
  openGraph: {
    type: "website",
    siteName: SITE_NAME,
    // Canadian site: .ca domain, CAD figures (Track 2).
    locale: OG_LOCALE,
    url: "./",
  },
  twitter: { card: "summary_large_image" },
};

// Browser UI colour (mobile address bar). White matches the sticky white
// header; the site has no dark theme (globals.css is light only). Not red:
// a red browser bar reads as an error state and clashes with the loss colour.
export const viewport: Viewport = {
  themeColor: "#ffffff",
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // One cached read shared by every page. Never throws; null means no real
  // rate could be read, and CurrencyProvider then asks in the browser.
  const exchangeRate = await getCachedExchangeRate();

  return (
    <html lang="en">
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased`}
      >
        <SecondClickGuard />
        <TranslationGuard />
        <CancelledLoadRescue />
        <AuthProvider>
          <UploadPrivacy />
          <CurrencyProvider initialRate={exchangeRate}>
            <Header />
            {children}
            <EmptyPageRescue />
            <Footer />
            <FreshFigures />
          </CurrencyProvider>
        </AuthProvider>
        <Analytics />
        <SpeedInsights />
      </body>
    </html>
  );
}
