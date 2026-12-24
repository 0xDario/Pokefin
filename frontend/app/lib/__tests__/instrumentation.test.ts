/** @jest-environment node */
import type { Instrumentation } from "next";

const mockServerConfigLoaded = jest.fn();
const mockEdgeConfigLoaded = jest.fn();
const mockCaptureRequestError = jest.fn();

jest.mock("../../../sentry.server.config", () => {
  mockServerConfigLoaded();
  return {};
});
jest.mock("../../../sentry.edge.config", () => {
  mockEdgeConfigLoaded();
  return {};
});
jest.mock("@sentry/nextjs", () => ({
  captureRequestError: (...a: unknown[]) => mockCaptureRequestError(...a),
}));

const ENV_KEYS = ["NEXT_RUNTIME", "NEXT_PUBLIC_SENTRY_DSN", "SENTRY_DSN"] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const DSN = "https://k@o1.ingest.us.sentry.io/2";

// Fresh module per case: the sentry.*.config mocks count how often they load.
function load() {
  return import("../../../instrumentation");
}

beforeEach(() => {
  jest.resetModules();
  jest.clearAllMocks();
  for (const k of ENV_KEYS) delete process.env[k];
});
afterAll(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

it("loads no Sentry config while no DSN is set", async () => {
  process.env.NEXT_RUNTIME = "nodejs";
  await (await load()).register();
  expect(mockServerConfigLoaded).not.toHaveBeenCalled();
  expect(mockEdgeConfigLoaded).not.toHaveBeenCalled();
});

it("loads the server Sentry config in the Node.js runtime", async () => {
  process.env.NEXT_RUNTIME = "nodejs";
  process.env.SENTRY_DSN = DSN; // a server-only DSN is enough
  await (await load()).register();
  expect(mockServerConfigLoaded).toHaveBeenCalledTimes(1);
  expect(mockEdgeConfigLoaded).not.toHaveBeenCalled();
});

it("loads the edge Sentry config in the edge runtime", async () => {
  process.env.NEXT_RUNTIME = "edge";
  process.env.NEXT_PUBLIC_SENTRY_DSN = DSN;
  await (await load()).register();
  expect(mockEdgeConfigLoaded).toHaveBeenCalledTimes(1);
  expect(mockServerConfigLoaded).not.toHaveBeenCalled();
});

it("forwards request errors to Sentry only when a DSN is set", async () => {
  const { onRequestError } = await load();
  const err = new Error("boom");
  const request: Parameters<Instrumentation.onRequestError>[1] = {
    path: "/api/x",
    method: "GET",
    headers: {},
  };
  const context: Parameters<Instrumentation.onRequestError>[2] = {
    routerKind: "App Router",
    routePath: "/api/x",
    routeType: "route",
    revalidateReason: undefined,
  };
  await onRequestError(err, request, context);
  expect(mockCaptureRequestError).not.toHaveBeenCalled();

  process.env.SENTRY_DSN = DSN;
  await onRequestError(err, request, context);
  expect(mockCaptureRequestError).toHaveBeenCalledWith(err, request, context);
});
