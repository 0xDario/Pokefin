import { act, fireEvent, render, screen } from "@testing-library/react";

let mockScriptMissing = true;
let mockRequests = 0;
jest.mock("../ChartBundle", () => {
  mockRequests += 1;
  if (mockScriptMissing) throw Object.assign(new Error("Failed to load chunk"), { name: "ChunkLoadError" });
  return { PriceChart: () => <p>The chart</p> };
});
jest.mock("../../../lib/logger", () => ({ logCaughtError: jest.fn() }));

import { logCaughtError } from "../../../lib/logger";
import LazyChart from "../LazyChart";

beforeEach(() => {
  mockScriptMissing = true;
  mockRequests = 0;
  jest.clearAllMocks();
});

const Page = ({ charts = 1 }) => (
  <main>
    <h1>Price</h1>
    {Array.from({ length: charts }, (_, i) => (
      <section key={i}>
        <LazyChart heightClassName="h-[200px]">{({ PriceChart }) => <PriceChart data={[]} range="1Y" />}</LazyChart>
      </section>
    ))}
  </main>
);
const press = (name: string, index = 0) => {
  const button = screen.getAllByRole("button", { name })[index];
  button.focus();
  return act(async () => fireEvent.click(button));
};

// The order matters: once the script is loaded it stays.
it("keeps the page when the script does not load, and offers a reload after a second failure", async () => {
  await act(async () => void render(<Page />));
  expect(screen.getByRole("heading", { name: "Price" })).toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent("The chart could not be loaded.");
  expect(screen.getByRole("alert").closest(".h-\\[200px\\]")).not.toBeNull();
  expect(mockRequests).toBe(1);
  expect(logCaughtError).toHaveBeenCalledWith("chart_script_failed", expect.objectContaining({ name: "ChunkLoadError" }));

  await press("Try again");
  expect(mockRequests).toBe(2);
  expect(screen.getByRole("alert")).toHaveTextContent("The chart still could not be loaded.");
  expect(screen.getByRole("button", { name: "Reload the page" })).toHaveFocus();
});

it("asks for the script again, once for all charts, and shows them all", async () => {
  await act(async () => void render(<Page charts={2} />));
  expect(screen.getAllByRole("alert")).toHaveLength(2);
  expect(mockRequests).toBe(1);

  mockScriptMissing = false;
  await press("Try again", 1);
  expect(mockRequests).toBe(2);
  expect(screen.getAllByText("The chart")).toHaveLength(2);
  expect(screen.queryByRole("alert")).toBeNull();
  // The pressed button is gone. The keyboard goes on from where its chart is.
  expect(screen.getAllByText("The chart")[1].parentElement).toHaveFocus();
});

it("shows a later chart at once", () => {
  render(<Page />);
  expect(screen.getByText("The chart")).toBeInTheDocument();
  expect(mockRequests).toBe(0);
});
