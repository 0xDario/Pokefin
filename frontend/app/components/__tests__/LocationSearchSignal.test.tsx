import { render } from "@testing-library/react";

// The "mock" prefix is required: jest.mock factories may only reference
// out-of-scope variables whose names start with "mock".
let mockCurrentSearch = "";
jest.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(mockCurrentSearch),
}));

jest.mock("../../lib/locationSearch", () => ({
  reportRouterSearch: jest.fn(),
}));

import { reportRouterSearch } from "../../lib/locationSearch";
import LocationSearchSignal from "../LocationSearchSignal";

const reportMock = reportRouterSearch as jest.MockedFunction<typeof reportRouterSearch>;

describe("LocationSearchSignal", () => {
  it("reports on mount and whenever the App Router's search params change", () => {
    const { rerender, container } = render(<LocationSearchSignal />);
    expect(container).toBeEmptyDOMElement();
    expect(reportMock).toHaveBeenCalledTimes(1);
    expect(reportMock).toHaveBeenLastCalledWith("");

    rerender(<LocationSearchSignal />); // same params: no new report
    expect(reportMock).toHaveBeenCalledTimes(1);

    mockCurrentSearch = "gen=XY";
    rerender(<LocationSearchSignal />);
    expect(reportMock).toHaveBeenCalledTimes(2);
    expect(reportMock).toHaveBeenLastCalledWith("gen=XY");
  });
});
