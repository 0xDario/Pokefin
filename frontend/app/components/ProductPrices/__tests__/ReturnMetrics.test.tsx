import { render, screen } from "@testing-library/react";
import ReturnMetrics from "../shared/ReturnMetrics";

// The RPC value is missing here, so the component recomputes the return from
// history. It must pick the same anchor the RPC would: the newest row whose UTC
// date is on or before (today's UTC date minus N days). CI runs this file west
// and east of UTC as well.
function renderAt(now: string, rows: Array<[string, number]>) {
  jest.useFakeTimers({ now: new Date(now) });
  render(
    <ReturnMetrics
      chartTimeframe="7D"
      selectedCurrency="USD"
      exchangeRate={1.36}
      returnMetrics={null}
      usdPrice={132}
      history={rows.map(([recorded_at, usd_price]) => ({ recorded_at, usd_price }))}
    />
  );
}

describe("ReturnMetrics history fallback (F122)", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it("anchors 7D on the UTC calendar day before the day's scrape", () => {
    renderAt("2026-02-10T02:00:00Z", [
      ["2026-02-02T04:00:00", 100],
      ["2026-02-03T04:00:00", 110],
      ["2026-02-10T01:00:00", 132],
    ]);
    // (132 - 110) / 110 from the 02-03 row. The old instant comparison used the
    // 02-02 row and printed +32.00%.
    expect(screen.getByText(/^7D:/)).toHaveTextContent("7D: +20.00%");
  });

  it("shows no 7D return when no row reaches back 7 UTC days", () => {
    renderAt("2026-09-30T20:00:00Z", [
      ["2026-09-24T04:00:00", 100],
      ["2026-09-30T04:00:00", 132],
    ]);
    // Nothing on or before 09-23, so there is no 7D anchor. East of UTC the old
    // code read the 09-24 row as 09-23 and printed "7D: +32.00%".
    expect(screen.getByText(/^1D:/)).toHaveTextContent("1D: +32.00%");
    expect(screen.queryByText(/^7D:/)).not.toBeInTheDocument();
  });
});
