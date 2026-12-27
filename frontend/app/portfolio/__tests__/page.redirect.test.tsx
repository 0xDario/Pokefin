import { render, screen } from "@testing-library/react";

// Without push: the page would then stay behind Back, and send the visitor on again.
const mockReplace = jest.fn();
const mockRouter = { replace: mockReplace };
jest.mock("next/navigation", () => ({ useRouter: () => mockRouter }));
jest.mock("../../components/Portfolio/PortfolioDashboard", () => ({ __esModule: true, default: () => null }));
jest.mock("../../lib/exchangeRate", () => ({
  // Never settles: these tests do not look at the exchange rate.
  fetchLatestExchangeRateClient: () => new Promise(() => {}),
}));

type Session = { sessionStatus: string; signedOutHere?: boolean; user: { id: string } | null; loading: boolean };
let mockSession: Session;
jest.mock("../../context/AuthContext", () => ({
  useAuth: () => ({ ...mockSession, refreshSession: jest.fn() }),
}));

import PortfolioPage from "../page";

beforeEach(() => mockReplace.mockReset());

it("sends a visitor whose session ended to sign in, and back here afterwards", () => {
  mockSession = { sessionStatus: "anonymous", user: null, loading: false };
  render(<PortfolioPage />);
  expect(mockReplace.mock.calls).toEqual([["/auth/login?next=%2Fportfolio"]]);
});

it.each([
  ["signed out here", true, "/"],
  ["lost the session", false, "/auth/login?next=%2Fportfolio"],
])("a visitor who %s goes to the right place", (_label, signedOutHere, target) => {
  mockSession = { sessionStatus: "authenticated", user: { id: "u1" }, loading: false };
  const { rerender } = render(<PortfolioPage />);
  expect(mockReplace).not.toHaveBeenCalled();
  mockSession = { sessionStatus: "anonymous", signedOutHere, user: null, loading: false };
  rerender(<PortfolioPage />);
  expect(mockReplace.mock.calls).toEqual([[target]]);
});

it("asks a visitor who signed out earlier and comes back to sign in", () => {
  mockSession = { sessionStatus: "anonymous", signedOutHere: true, user: null, loading: false };
  render(<PortfolioPage />);
  expect(mockReplace.mock.calls).toEqual([["/auth/login?next=%2Fportfolio"]]);
});

it.each([true, false])("does not send anyone away before the server has answered (loading: %s)", (loading) => {
  mockSession = { sessionStatus: "unknown", user: null, loading };
  render(<PortfolioPage />);
  expect(mockReplace).not.toHaveBeenCalled();
  if (!loading) expect(screen.getByRole("alert")).toBeInTheDocument();
});
