/** @jest-environment node */
jest.mock("next/cache", () => ({ revalidateTag: jest.fn() }));

import { revalidateTag } from "next/cache";
import { NextRequest } from "next/server";
import { POST } from "../route";
import { SCRAPE_REVALIDATED_TAGS } from "../../../lib/cacheTags";

const SECRET = "s".repeat(40);
const revalidateTagMock = revalidateTag as jest.Mock;

function post(headers: Record<string, string> = {}) {
  return POST(
    new NextRequest("http://localhost/api/revalidate", { method: "POST", headers })
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  process.env.REVALIDATE_SECRET = SECRET;
});

afterAll(() => {
  delete process.env.REVALIDATE_SECRET;
});

it("fails closed with 503 when the secret is unset", async () => {
  delete process.env.REVALIDATE_SECRET;
  const res = await post({ "x-revalidate-secret": SECRET });
  expect(res.status).toBe(503);
  expect(revalidateTagMock).not.toHaveBeenCalled();
});

it("fails closed with 503 when the secret is shorter than 32 characters", async () => {
  process.env.REVALIDATE_SECRET = "short";
  const res = await post({ "x-revalidate-secret": "short" });
  expect(res.status).toBe(503);
  expect(revalidateTagMock).not.toHaveBeenCalled();
});

it.each([
  ["no header", {}],
  ["a wrong secret of the same length", { "x-revalidate-secret": "t".repeat(40) }],
  ["a wrong secret of another length", { "x-revalidate-secret": "nope" }],
  ["the secret in another header", { authorization: `Bearer ${SECRET}` }],
])("rejects %s with 401", async (_label, headers) => {
  const res = await post(headers as Record<string, string>);
  expect(res.status).toBe(401);
  expect(revalidateTagMock).not.toHaveBeenCalled();
});

it("marks the data stale but keeps it, and drops the pages", async () => {
  const res = await post({ "x-revalidate-secret": SECRET });
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(revalidateTagMock.mock.calls).toEqual([
    ["market-products", "max"],
    ["set-analytics", "max"],
    ["exchange-rate", "max"],
    // Stale would not do: Next serves a stale page to every prefetch.
    ["market-pages", { expire: 0 }],
    // Nor for a route handler, which would hand out the stale entry.
    ["current-data", { expire: 0 }],
  ]);
  const body = await res.json();
  expect(body.revalidated).toEqual([...SCRAPE_REVALIDATED_TAGS]);
});
