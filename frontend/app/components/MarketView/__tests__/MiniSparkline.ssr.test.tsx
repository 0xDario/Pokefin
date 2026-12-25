/** @jest-environment node */
import { renderToStaticMarkup } from "react-dom/server";
import MiniSparkline from "../MiniSparkline";

it("renders the polyline on the server", () => {
  const html = renderToStaticMarkup(
    <MiniSparkline prices={[10, 11]} />
  );
  expect(html).toContain("<polyline");
});
