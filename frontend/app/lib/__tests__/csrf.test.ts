/** @jest-environment node */
/**
 * The CSRF gate in front of every state-changing route (review F050).
 * ALLOWED_ORIGINS is computed when the module loads, so each case loads it anew.
 */
import { NextRequest } from "next/server";

type CsrfModule = typeof import("../csrf");

async function loadCsrf(siteUrl?: string): Promise<CsrfModule> {
  if (siteUrl === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
  else process.env.NEXT_PUBLIC_SITE_URL = siteUrl;
  let mod: CsrfModule | undefined;
  await jest.isolateModulesAsync(async () => {
    mod = await import("../csrf");
  });
  return mod!;
}

const ORIGINAL_NODE_ENV = process.env.NODE_ENV;
afterEach(() => Object.assign(process.env, { NODE_ENV: ORIGINAL_NODE_ENV }));

function post(headers: Record<string, string>) {
  return new NextRequest("https://pokefin.ca/api/x", { method: "POST", headers });
}

const ORIGINAL_SITE_URL = process.env.NEXT_PUBLIC_SITE_URL;
afterAll(() => {
  if (ORIGINAL_SITE_URL === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
  else process.env.NEXT_PUBLIC_SITE_URL = ORIGINAL_SITE_URL;
});

describe("isAllowedOrigin", () => {
  it("accepts the site on both hosts and nothing that merely looks like it", async () => {
    const { isAllowedOrigin } = await loadCsrf();
    expect(isAllowedOrigin("https://pokefin.ca")).toBe(true);
    expect(isAllowedOrigin("https://www.pokefin.ca")).toBe(true);
    expect(isAllowedOrigin(null)).toBe(false);
    expect(isAllowedOrigin("")).toBe(false);
    expect(isAllowedOrigin("https://evil.example")).toBe(false);
    expect(isAllowedOrigin("https://pokefin.ca.evil.example")).toBe(false);
    expect(isAllowedOrigin("http://pokefin.ca")).toBe(false);
  });

  it("accepts NEXT_PUBLIC_SITE_URL only when it is configured", async () => {
    expect((await loadCsrf("https://preview.example")).isAllowedOrigin("https://preview.example")).toBe(true);
    expect((await loadCsrf()).isAllowedOrigin("https://preview.example")).toBe(false);
  });

  it("accepts localhost outside production only", async () => {
    const { isAllowedOrigin } = await loadCsrf();
    expect(isAllowedOrigin("http://localhost:3000")).toBe(true);
    Object.assign(process.env, { NODE_ENV: "production" });
    expect(isAllowedOrigin("http://localhost:3000")).toBe(false);
  });
});

async function expectForbidden(res: Response | null) {
  expect(res?.status).toBe(403);
  expect(await res!.json()).toEqual({ error: "Forbidden" });
}

describe("rejectIfCsrfFails", () => {
  it("refuses a request without the app header, or with the wrong value", async () => {
    const { rejectIfCsrfFails } = await loadCsrf();
    const origin = "https://pokefin.ca";
    await expectForbidden(rejectIfCsrfFails(post({ origin })));
    await expectForbidden(rejectIfCsrfFails(post({ origin, "x-pokefin-request": "true" })));
  });

  it("refuses the app header without an allowed Origin", async () => {
    const { rejectIfCsrfFails } = await loadCsrf();
    await expectForbidden(rejectIfCsrfFails(post({ "x-pokefin-request": "1" })));
    await expectForbidden(
      rejectIfCsrfFails(post({ "x-pokefin-request": "1", origin: "https://evil.example" }))
    );
  });

  it("lets the app's own request through", async () => {
    const { rejectIfCsrfFails } = await loadCsrf();
    expect(
      rejectIfCsrfFails(post({ "x-pokefin-request": "1", origin: "https://pokefin.ca" }))
    ).toBeNull();
  });
});

describe("rejectIfBodyTooLarge", () => {
  it("refuses a declared length above the cap", async () => {
    const { rejectIfBodyTooLarge } = await loadCsrf();
    const res = rejectIfBodyTooLarge(post({ "content-length": "2048" }), 1024);
    expect(res?.status).toBe(413);
    expect(await res!.json()).toEqual({ error: "Payload too large" });
  });

  it("accepts a length at the cap, a missing header and an unreadable one", async () => {
    const { rejectIfBodyTooLarge } = await loadCsrf();
    expect(rejectIfBodyTooLarge(post({ "content-length": "1024" }), 1024)).toBeNull();
    expect(rejectIfBodyTooLarge(post({}), 1024)).toBeNull();
    expect(rejectIfBodyTooLarge(post({ "content-length": "abc" }), 1024)).toBeNull();
  });
});

describe("rejectIfNotAppRequest", () => {
  it("refuses a missing or wrong app header", async () => {
    const { rejectIfNotAppRequest } = await loadCsrf();
    await expectForbidden(rejectIfNotAppRequest(post({})));
    await expectForbidden(rejectIfNotAppRequest(post({ "x-pokefin-request": "true" })));
  });

  it("does not need an Origin: browsers omit it on same-origin GET", async () => {
    const { rejectIfNotAppRequest } = await loadCsrf();
    expect(rejectIfNotAppRequest(post({ "x-pokefin-request": "1" }))).toBeNull();
  });
});
