import { act, render, renderHook, screen } from "@testing-library/react";
import UploadBox from "../UploadBox";
import UploadPrivacy from "../UploadPrivacy";
import { getKeptPortfolio, keepPortfolio, type KeptPortfolio } from "../../lib/portfolioMemory";
import { resetSellerSessionForTests, setPicks, updateSellerSession, useSellerSession } from "../sellerSession";

type Auth = { user: { id: string } | null; sessionStatus: string; sessionNotice?: string | null };
let auth: Auth;
jest.mock("../../context/AuthContext", () => ({ useAuth: () => auth }));

const UNKNOWN: Auth = { user: null, sessionStatus: "unknown" };
const NOBODY: Auth = { user: null, sessionStatus: "anonymous", sessionNotice: null };
const ENDED: Auth = { ...NOBODY, sessionNotice: "session_ended" };
const signedIn = (id: string): Auth => ({ user: { id }, sessionStatus: "authenticated", sessionNotice: null });

const Box = () => <UploadBox {...useSellerSession()} />;

const uploadFile = () =>
  act(() => {
    updateSellerSession({ upload: { fileName: "costs.csv", rows: [], pictureRows: 0 }, wasSignedOut: false });
    setPicks({ row: 1 });
  });

/** Uploads while the first state holds, then goes through the others. Returns what is left. */
function after(...states: Auth[]) {
  resetSellerSessionForTests();
  auth = states[0];
  const { rerender } = render(<UploadPrivacy />);
  uploadFile();
  for (const state of states.slice(1)) {
    auth = state;
    rerender(<UploadPrivacy />);
  }
  const { upload, picks } = renderHook(() => useSellerSession()).result.current;
  return { file: upload?.fileName, picks };
}

const KEPT = { file: "costs.csv", picks: { row: 1 } };
const GONE = { file: undefined, picks: {} };

it.each<[string, Auth[]]>([
  ["signing out", [signedIn("a"), NOBODY]],
  ["signing in after the upload and out again", [NOBODY, signedIn("a"), NOBODY]],
  ["another account taking its place", [NOBODY, signedIn("a"), signedIn("b")]],
  ["a session that ended by itself", [signedIn("a"), ENDED]],
  ["signing out when the upload came before the first session check", [UNKNOWN, signedIn("a"), NOBODY]],
])("forgets the file and the choices on %s", (_, states) => {
  expect(after(...states)).toEqual(GONE);
});

it.each<[string, Auth[]]>([
  ["a visitor without an account", [UNKNOWN, NOBODY]],
  ["a visitor who signs in", [NOBODY, signedIn("a")]],
  ["an account whose details are read again", [signedIn("a"), signedIn("a")]],
])("keeps the file for %s", (_, states) => {
  expect(after(...states)).toEqual(KEPT);
});

it.each<[string, Auth, string | undefined]>([
  ["is forgotten on signing out", NOBODY, undefined],
  ["is forgotten when another account takes its place", signedIn("b"), undefined],
  ["stays for the same account", signedIn("a"), "a"],
])("the last portfolio %s", (_, next, left) => {
  auth = signedIn("a");
  const { rerender } = render(<UploadPrivacy />);
  keepPortfolio({ userId: "a" } as KeptPortfolio);
  auth = next;
  rerender(<UploadPrivacy />);
  expect(getKeptPortfolio("a")?.userId).toBe(left);
});

it("says why the file is gone when the session ended by itself, until a file is chosen", () => {
  after(signedIn("a"), ENDED);
  render(<Box />);
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Your session ended, so we removed your file and the choices you made. Choose the file again to go on."
  );
  uploadFile();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("says nothing after a sign-out in this browser, nor to somebody who had no file", () => {
  after(signedIn("a"), NOBODY);
  const { unmount } = render(<Box />);
  expect(screen.queryByRole("alert")).toBeNull();
  unmount();

  resetSellerSessionForTests();
  auth = signedIn("a");
  const { rerender } = render(<UploadPrivacy />);
  auth = ENDED;
  rerender(<UploadPrivacy />);
  render(<Box />);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("keeps a file that is chosen after signing out", () => {
  after(signedIn("a"), NOBODY);
  uploadFile();
  expect(renderHook(() => useSellerSession()).result.current.upload?.fileName).toBe("costs.csv");
});
