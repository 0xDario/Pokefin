import fs from "node:fs";
import path from "node:path";
import { render, waitFor } from "@testing-library/react";

const mockCaptureException = jest.fn();
jest.mock("@sentry/nextjs", () => ({
  captureException: (...args: unknown[]) => mockCaptureException(...args),
}));

import ErrorPage from "../error";

const ORIGINAL_DSN = process.env.NEXT_PUBLIC_SENTRY_DSN;
afterEach(() => {
  if (ORIGINAL_DSN === undefined) delete process.env.NEXT_PUBLIC_SENTRY_DSN;
  else process.env.NEXT_PUBLIC_SENTRY_DSN = ORIGINAL_DSN;
  mockCaptureException.mockReset();
});

it("reports the error when a DSN is set", async () => {
  process.env.NEXT_PUBLIC_SENTRY_DSN = "https://key@o1.ingest.us.sentry.io/2";
  const error = new Error("boom");
  render(<ErrorPage error={error} reset={() => {}} />);
  await waitFor(() => expect(mockCaptureException).toHaveBeenCalledWith(error));
});

it("does nothing without a DSN", async () => {
  delete process.env.NEXT_PUBLIC_SENTRY_DSN;
  render(<ErrorPage error={new Error("quiet")} reset={() => {}} />);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(mockCaptureException).not.toHaveBeenCalled();
});

// These files, the logger and the instrumentation files are part of every page
// or every cold start; a static import would load the whole SDK there.
it.each([
  "app/error.tsx",
  "app/global-error.tsx",
  "app/lib/logger.ts",
  "app/lib/sentryScrub.ts",
  "instrumentation.ts",
  "instrumentation-client.ts",
])("%s never imports the Sentry SDK statically", (file) => {
  const source = fs.readFileSync(path.join(__dirname, "..", "..", file), "utf8");
  expect(source).not.toMatch(/^\s*import\s[^;]*["']@sentry\/nextjs["']/m);
  expect(source).toContain('import("@sentry/nextjs")');
});
