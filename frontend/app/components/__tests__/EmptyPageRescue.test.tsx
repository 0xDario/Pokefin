import { act, render } from "@testing-library/react";
import EmptyPageRescue from "../EmptyPageRescue";

let mockPathname = "/market";
jest.mock("next/navigation", () => ({ usePathname: () => mockPathname }));
jest.mock("../ProductLoadingScreen", () => ({ ProductOutlineScreen: () => <p>outline</p> }));

const reload = jest.fn();
const wait = (ms: number) => act(() => { jest.advanceTimersByTime(ms); });

/** The site after a navigation to `pathname`, with or without a page in it. */
function Site({ page }: { page: boolean }) {
  return (
    <>
      <EmptyPageRescue reload={reload} />
      {page && <main>Page</main>}
    </>
  );
}

beforeAll(() => jest.useFakeTimers());
afterAll(() => jest.useRealTimers());
beforeEach(() => {
  reload.mockClear();
  mockPathname = "/market";
});

it("loads the page in full when a click ends on an empty one, and shows the outline of a product meanwhile", () => {
  const { rerender, container } = render(<Site page />);
  mockPathname = "/product/7";
  rerender(<Site page={false} />);
  expect(reload).not.toHaveBeenCalled();
  wait(300);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(container).toHaveTextContent("outline");
  wait(10_000);
  expect(reload).toHaveBeenCalledTimes(1);
});

it("leaves a page alone that is there, also one that takes a moment", () => {
  const { rerender } = render(<Site page />);
  mockPathname = "/prices";
  rerender(<Site page />);
  wait(10_000);
  mockPathname = "/product/7";
  rerender(<Site page={false} />);
  wait(200);
  rerender(<Site page />);
  wait(10_000);
  expect(reload).not.toHaveBeenCalled();
});

it("only judges the last of several quick clicks", () => {
  const { rerender } = render(<Site page />);
  mockPathname = "/product/7";
  rerender(<Site page={false} />);
  wait(200);
  mockPathname = "/prices";
  rerender(<Site page />);
  wait(10_000);
  expect(reload).not.toHaveBeenCalled();
});

it("never reloads a page that came from the server, so it cannot go round in circles", () => {
  render(<Site page={false} />);
  wait(10_000);
  expect(reload).not.toHaveBeenCalled();
});
