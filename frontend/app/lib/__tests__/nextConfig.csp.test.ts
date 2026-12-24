/** @jest-environment node */
import type { NextConfig } from "next";

jest.mock("@sentry/nextjs/config", () => ({ withSentryConfig: (config: unknown) => config }));

type HeaderList = Array<{ key: string; value: string }>;

async function headersFor(dsn: string | undefined): Promise<HeaderList> {
  if (dsn === undefined) delete process.env.NEXT_PUBLIC_SENTRY_DSN;
  else process.env.NEXT_PUBLIC_SENTRY_DSN = dsn;
  let config: NextConfig | undefined;
  await jest.isolateModulesAsync(async () => {
    config = (await import("../../../next.config")).default;
  });
  const rules = await config!.headers!();
  return rules.find((r) => r.source === "/:path*")!.headers;
}
async function cspFor(dsn: string | undefined): Promise<string> {
  const headers = await headersFor(dsn);
  return headers.find((h) => h.key === "Content-Security-Policy")!.value;
}
const directive = (csp: string, name: string) =>
  csp.split("; ").find((d) => d.startsWith(`${name} `)) ?? "";

const SAVED_DSN = process.env.NEXT_PUBLIC_SENTRY_DSN;
afterEach(() => {
  if (SAVED_DSN === undefined) delete process.env.NEXT_PUBLIC_SENTRY_DSN;
  else process.env.NEXT_PUBLIC_SENTRY_DSN = SAVED_DSN;
});

const DSN = "https://abc123@o4507.ingest.us.sentry.io/4508";
const REPORT_URL = "https://o4507.ingest.us.sentry.io/api/4508/security/?sentry_key=abc123";

it("has no Sentry origin and no reporting without a DSN", async () => {
  const csp = await cspFor(undefined);
  expect(directive(csp, "connect-src")).toBe(
    "connect-src 'self' https://*.supabase.co https://challenges.cloudflare.com"
  );
  expect(csp).not.toMatch(/report-uri|report-to/);
  expect((await headersFor(undefined)).some((h) => h.key === "Reporting-Endpoints")).toBe(false);
});

it("allows exactly the DSN's ingest origin", async () => {
  const connect = directive(await cspFor(DSN), "connect-src");
  expect(connect.endsWith(" https://o4507.ingest.us.sentry.io")).toBe(true);
  expect(connect).not.toContain("*.ingest");
  expect(connect).not.toContain("abc123");
});

it("reports violations of the enforced policy to the project's security endpoint", async () => {
  const csp = await cspFor(DSN);
  expect(directive(csp, "report-uri")).toBe(`report-uri ${REPORT_URL}`);
  expect(directive(csp, "report-to")).toBe("report-to csp-endpoint");
  expect(await headersFor(DSN)).toContainEqual({
    key: "Reporting-Endpoints",
    value: `csp-endpoint="${REPORT_URL}"`,
  });
  expect((await headersFor(DSN)).some((h) => h.key === "Content-Security-Policy-Report-Only")).toBe(false);
});

it("ignores a malformed, non-https or empty DSN", async () => {
  for (const dsn of ["not a url", "http://k@o1.ingest.sentry.io/2", "https://o1.ingest.sentry.io/2", ""]) {
    const csp = await cspFor(dsn);
    expect(directive(csp, "connect-src")).not.toContain("sentry");
    expect(csp).not.toMatch(/report-uri|report-to/);
  }
});

it("keeps script-src on 'unsafe-inline' without nonces or hashes", async () => {
  const script = directive(await cspFor(undefined), "script-src");
  expect(script).toContain("'unsafe-inline'");
  expect(script).not.toMatch(/'nonce-|'sha(256|384|512)-|strict-dynamic/);
});
