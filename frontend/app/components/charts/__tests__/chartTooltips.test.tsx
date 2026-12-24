// The tooltips never render Recharts parts; stub the module so importing the
// chart files does not pull Recharts into jsdom.
jest.mock("recharts", () => ({}));

import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { AllocationTooltip } from "../AllocationChartImpl";
import { PortfolioTooltip } from "../PortfolioChartImpl";
import { PriceDot, PriceTooltip } from "../../PriceChart";

describe("AllocationTooltip", () => {
  const payload = [{ payload: { name: "151", value: 1234.5, percentage: 42.25, color: "#000" } }];

  it("renders nothing while nothing is hovered", () => {
    const { container } = render(<AllocationTooltip active={false} payload={payload} currency="CAD" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the slice's name, value and share", () => {
    render(<AllocationTooltip active payload={payload} currency="CAD" />);
    expect(screen.getByText("151")).toBeInTheDocument();
    expect(screen.getByText("C$1,234.50")).toBeInTheDocument();
    expect(screen.getByText("42.3%")).toBeInTheDocument();
  });
});

describe("PortfolioTooltip", () => {
  it("renders nothing for a day without a value", () => {
    const { container } = render(<PortfolioTooltip active payload={[{ value: null }]} currency="USD" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the day, the value and how much of the portfolio was priced", () => {
    render(
      <PortfolioTooltip
        active
        label="Sep 25"
        currency="USD"
        payload={[{ value: 1500, payload: { isPartial: true, pricedProducts: 2, heldProducts: 3 } }]}
      />
    );
    expect(screen.getByText("Sep 25")).toBeInTheDocument();
    expect(screen.getByText("US$1,500.00")).toBeInTheDocument();
    expect(screen.getByText(/2 of 3/)).toBeInTheDocument();
  });

  it("does not mention coverage when every product is priced", () => {
    render(<PortfolioTooltip active currency="USD" payload={[{ value: 1500, payload: { isPartial: false } }]} />);
    expect(screen.queryByText(/products priced/)).not.toBeInTheDocument();
  });
});

describe("PriceTooltip", () => {
  const payload = [
    { dataKey: "volume", value: 7 },
    { dataKey: "price", value: 12.5, payload: { volume: 7, volumeIsWeekly: true } },
  ];

  it("shows the price, not the first entry, and the sales", () => {
    render(<PriceTooltip active payload={payload} currency="USD" hasVolume />);
    expect(screen.getByText("US$12.50")).toBeInTheDocument();
    expect(screen.getByText("7 sold (week)")).toBeInTheDocument();
  });

  it("leaves the sales out when the chart has no bars", () => {
    render(<PriceTooltip active payload={payload} currency="USD" hasVolume={false} />);
    expect(screen.getByText("US$12.50")).toBeInTheDocument();
    expect(screen.queryByText(/sold/)).not.toBeInTheDocument();
  });

  it("renders nothing for a day without a price", () => {
    const { container } = render(
      <PriceTooltip active payload={[{ dataKey: "price", value: null }]} currency="USD" hasVolume />
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe("PriceDot", () => {
  const dots = (price: number | null) =>
    render(
      <svg>
        <PriceDot cx={1} cy={2} payload={{ price }} />
      </svg>
    ).container.querySelectorAll("circle");

  it("draws a dot only where there is a price", () => {
    expect(dots(null)).toHaveLength(0);
    expect(dots(10)).toHaveLength(1);
  });
});
