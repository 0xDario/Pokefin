import { render, screen } from "@testing-library/react";

const mockPush = jest.fn();
const mockRouter = { push: mockPush };
jest.mock("next/navigation", () => ({ useRouter: () => mockRouter }));
jest.mock("../../components/Portfolio/PortfolioDashboard", () => ({ __esModule: true, default: () => null }));
jest.mock("../../lib/exchangeRate", () => ({
  // Never settles: these tests do not look at the exchange rate.
  fetchLatestExchangeRateClient: () => new Promise(() => {}),
}));

type Session = { sessionStatus: string; user: null; loading: boolean };
let mockSession: Session;
jest.mock("../../context/AuthContext", () => ({
  useAuth: () => ({ ...mockSession, refreshSession: jest.fn() }),
}));

import PortfolioPage from "../page";

beforeEach(() => mockPush.mockReset());

it("sends a visitor whose session ended to sign in, and back here afterwards", () => {
  mockSession = { sessionStatus: "anonymous", user: null, loading: false };
  render(<PortfolioPage />);
  expect(mockPush.mock.calls).toEqual([["/auth/login?next=%2Fportfolio"]]);
});

it.each([true, false])("does not send anyone away before the server has answered (loading: %s)", (loading) => {
  mockSession = { sessionStatus: "unknown", user: null, loading };
  render(<PortfolioPage />);
  expect(mockPush).not.toHaveBeenCalled();
  if (!loading) expect(screen.getByRole("alert")).toBeInTheDocument();
});
