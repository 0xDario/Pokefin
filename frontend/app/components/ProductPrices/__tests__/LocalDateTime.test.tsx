import { render } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import LocalDateTime from "../shared/LocalDateTime";

// 20:00:48 UTC is 3:00:48 PM in the zone jest.config.js pins (EST in December).
const ISO = "2026-12-06T20:00:48Z";
const AS_UTC = "12/6/2026, 8:00:48 PM UTC";

describe("LocalDateTime", () => {
  it("renders UTC on the server, whatever zone the server is in", () => {
    expect(renderToString(<LocalDateTime iso={ISO} />)).toBe(AS_UTC);
  });

  it("hydrates against the server text, then switches to the viewer's zone", () => {
    const consoleError = jest.spyOn(console, "error").mockImplementation(() => {});
    const container = document.createElement("div");
    container.innerHTML = renderToString(<LocalDateTime iso={ISO} />);
    document.body.appendChild(container);

    render(<LocalDateTime iso={ISO} />, { container, hydrate: true });

    // A hydration mismatch is reported through console.error.
    expect(consoleError).not.toHaveBeenCalled();
    // Local time is in the machine's own locale ("PM" or "p.m."), so only the
    // zone-dependent parts are pinned down.
    expect(container.textContent).toMatch(/3:00:48.*EST$/);

    consoleError.mockRestore();
  });

  describe("with a shorter format", () => {
    // Just after midnight UTC on the 7th is still the evening of the 6th here.
    const LATE = "2026-12-07T00:04:00Z";
    const SHORT: Intl.DateTimeFormatOptions = {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    };

    it("still names the zone on the server", () => {
      expect(renderToString(<LocalDateTime iso={LATE} format={SHORT} />)).toBe(
        "Dec 7, 12:04 AM UTC"
      );
    });

    it("shows the viewer's own day and hour once mounted", () => {
      const { container } = render(<LocalDateTime iso={LATE} format={SHORT} />);

      expect(container.textContent).toMatch(/^Dec\.? 6, 7:04/);
      expect(container.textContent).not.toMatch(/UTC|EST/);
    });
  });

  it("says Unknown for a value that is not a timestamp", () => {
    const { container } = render(<LocalDateTime iso="not a dateZ" />);

    expect(container.textContent).toBe("Unknown");
  });
});
