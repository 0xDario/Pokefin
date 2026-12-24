// Minimal stand-in for the Supabase REST API (PostgREST), used only to make
// `next build` work without network access to a real project.
//
// Every request gets an empty result:
//   - `Accept: application/vnd.pgrst.object+json` (supabase-js `.single()`)
//     gets 406 + PGRST116, the status and code real PostgREST returns for
//     zero rows, so callers take their "no row" fallback path.
//   - everything else gets 200, body `[]`, `Content-Range: */0`.
//
// Never point a deployed build at this stub: prerendered pages bake in an
// empty catalog.
//
// Usage:
//   node scripts/supabase-stub.mjs            # listens on 127.0.0.1:54321
//   SUPABASE_STUB_PORT=0 node scripts/supabase-stub.mjs   # ephemeral port
//   SUPABASE_STUB_FIXTURE=catalog node scripts/supabase-stub.mjs   # two products
// Or import { startSupabaseStub } from another script.

import http from "node:http";
import { pathToFileURL } from "node:url";

export const DEFAULT_STUB_PORT = 54321;
const STUB_HOST = "127.0.0.1";

const PGRST116 = JSON.stringify({
  code: "PGRST116",
  details: "The result contains 0 rows",
  hint: null,
  message: "JSON object requested, multiple (or no) rows returned",
});

// Opt-in fixture data, for checking that prerendered pages contain real
// markup (WP08: /prices must ship product cards in its static HTML).
// Select with startSupabaseStub({ fixture: "catalog" }), or with
// SUPABASE_STUB_FIXTURE=catalog for build-with-stub.mjs and the CLI.
// Only get_market_product_summaries answers with rows; every other request
// keeps the empty behaviour above.
function catalogSummaryRows() {
  // Offset-less, like the RPC's recorded_at; recent, so the price freshness
  // guard (mapMarketSummaryRowToProduct) keeps the price.
  const now = new Date().toISOString().slice(0, 19);
  const base = {
    price_recorded_at: now,
    last_updated: now,
    variant: null,
    image_url: null,
    sku: null,
    set_expansion_type: null,
    return_1d: null,
    return_7d: null,
    return_30d: null,
    return_90d: null,
    return_180d: null,
    return_365d: null,
  };
  return [
    {
      ...base,
      id: 900001,
      usd_price: 123.45,
      url: "https://www.tcgplayer.com/product/900001",
      set_id: 9001,
      set_name: "Stubfixture Alpha",
      set_code: "SFA",
      set_release_date: "2026-01-16",
      generation_id: 901,
      generation_name: "Stubfixture Gen One",
      product_type_id: 1,
      product_type_name: "booster_box",
      product_type_label: "Booster Box",
    },
    {
      ...base,
      id: 900002,
      usd_price: 54.32,
      url: "https://www.tcgplayer.com/product/900002",
      set_id: 9002,
      set_name: "Stubfixture Beta",
      set_code: "SFB",
      set_release_date: "2025-11-14",
      generation_id: 902,
      generation_name: "Stubfixture Gen Two",
      product_type_id: 2,
      product_type_name: "elite_trainer_box",
      product_type_label: "Elite Trainer Box",
    },
  ];
}

const FIXTURES = {
  catalog: { "/rest/v1/rpc/get_market_product_summaries": catalogSummaryRows },
};

/**
 * Start the stub. Resolves once it is listening.
 * @param {{ port?: number, fixture?: string, onRequest?: (method: string, url: string) => void }} [options]
 * @returns {Promise<{ url: string, port: number, close: () => Promise<void> }>}
 */
export function startSupabaseStub({ port = DEFAULT_STUB_PORT, fixture, onRequest } = {}) {
  const fixtureRoutes = fixture ? FIXTURES[fixture] : undefined;
  if (fixture && !fixtureRoutes) {
    return Promise.reject(new Error(`Unknown SUPABASE_STUB_FIXTURE "${fixture}"`));
  }
  const server = http.createServer((req, res) => {
    // Drain the body (RPC calls POST JSON) before answering.
    req.resume();
    req.on("end", () => {
      const method = req.method ?? "GET";
      onRequest?.(method, req.url ?? "/");

      const accept = String(req.headers.accept ?? "");
      if (accept.includes("application/vnd.pgrst.object+json")) {
        res.writeHead(406, { "content-type": "application/json; charset=utf-8" });
        res.end(PGRST116);
        return;
      }

      const rowsFor = fixtureRoutes?.[(req.url ?? "/").split("?")[0]];
      if (rowsFor) {
        const rows = rowsFor();
        res.writeHead(200, {
          "content-type": "application/json; charset=utf-8",
          "content-range": `0-${rows.length - 1}/${rows.length}`,
        });
        res.end(method === "HEAD" ? undefined : JSON.stringify(rows));
        return;
      }

      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "content-range": "*/0",
      });
      res.end(method === "HEAD" ? undefined : "[]");
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, STUB_HOST, () => {
      server.off("error", reject);
      const address = server.address();
      const boundPort = typeof address === "object" && address ? address.port : port;
      resolve({
        url: `http://${STUB_HOST}:${boundPort}`,
        port: boundPort,
        close: () =>
          new Promise((done) => {
            server.closeAllConnections();
            server.close(() => done());
          }),
      });
    });
  });
}

// CLI mode: `node scripts/supabase-stub.mjs`
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = process.env.SUPABASE_STUB_PORT
    ? Number(process.env.SUPABASE_STUB_PORT)
    : DEFAULT_STUB_PORT;
  const stub = await startSupabaseStub({
    port,
    fixture: process.env.SUPABASE_STUB_FIXTURE || undefined,
    onRequest: (method, url) => console.log(`${method} ${url}`),
  });
  console.log(`[supabase-stub] listening on ${stub.url} (Ctrl+C to stop)`);
  const stop = async () => {
    await stub.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
