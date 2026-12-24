/** @jest-environment node */
import { renderToStaticMarkup } from "react-dom/server";
import MiniSparkline from "../MiniSparkline";

it("renders the polyline on the server", () => {
  const html = renderToStaticMarkup(
    <MiniSparkline
      history={[
        { usd_price: 10, recorded_at: "2026-09-01T04:00:00" },
        { usd_price: 11, recorded_at: "2026-09-02T04:00:00" },
      ]}
    />
  );
  expect(html).toContain("<polyline");
});
