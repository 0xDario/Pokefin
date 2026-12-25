import { act, render, screen } from "@testing-library/react";
import {
  createHistoryLoadingStore,
  useHasHistoryFailed,
  useIsHistoryLoading,
  type HistoryLoadingStore,
} from "../hooks/historyLoadingStore";

describe("createHistoryLoadingStore", () => {
  it("notifies once per real change", () => {
    const store = createHistoryLoadingStore();
    const listener = jest.fn();
    const unsubscribe = store.subscribe(listener);

    store.start(1);
    store.start(1);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.isLoading(1)).toBe(true);

    store.finish(2);
    expect(listener).toHaveBeenCalledTimes(1);
    store.finish(1);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(store.isLoading(1)).toBe(false);

    unsubscribe();
    store.start(3);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("keeps the id list's identity until it changes", () => {
    const store = createHistoryLoadingStore();
    const empty = store.getLoadingIds();
    expect(store.getLoadingIds()).toBe(empty);

    store.start(1);
    const one = store.getLoadingIds();
    expect(one).toEqual([1]);
    expect(store.getLoadingIds()).toBe(one);
    store.start(1);
    expect(store.getLoadingIds()).toBe(one);

    store.start(2);
    expect(store.getLoadingIds()).not.toBe(one);
    expect(store.getLoadingIds()).toEqual([1, 2]);
  });
});

it("remembers a failure until the next try, or until the history came another way", () => {
  const store = createHistoryLoadingStore();
  store.start(1);
  store.fail(1);
  store.finish(1);
  expect(store.hasFailed(1)).toBe(true);
  expect(store.hasFailed(2)).toBe(false);
  expect(store.getFailedIds()).toEqual([1]);
  store.start(1);
  expect(store.hasFailed(1)).toBe(false);
  store.fail(1);
  store.clearFailure(1);
  expect(store.getFailedIds()).toEqual([]);
});

describe("the hooks", () => {
  const renders: Record<string, number> = {};
  const countRender = (name: string) => {
    renders[name] = (renders[name] ?? 0) + 1;
  };

  function One({ store, id }: { store?: HistoryLoadingStore; id: number }) {
    countRender(`one-${id}`);
    return <p>{`${id}: ${useIsHistoryLoading(store, id)}`}</p>;
  }

  function Failed({ store, id }: { store: HistoryLoadingStore; id: number }) {
    return <p>{`${id} failed: ${useHasHistoryFailed(store, id)}`}</p>;
  }

  it("re-renders only the component whose product changed", () => {
    const store = createHistoryLoadingStore();
    render(
      <>
        <One store={store} id={1} />
        <One store={store} id={2} />
      </>
    );
    const before = { ...renders };

    act(() => store.start(1));
    expect(screen.getByText("1: true")).toBeInTheDocument();
    expect(screen.getByText("2: false")).toBeInTheDocument();
    expect(renders["one-1"]).toBe(before["one-1"] + 1);
    expect(renders["one-2"]).toBe(before["one-2"]);

    act(() => store.finish(1));
    expect(screen.getByText("1: false")).toBeInTheDocument();
  });

  it("remembers a failure until the next try", () => {
    const store = createHistoryLoadingStore();
    render(<Failed store={store} id={1} />);
    act(() => {
      store.start(1);
      store.fail(1);
      store.finish(1);
    });
    expect(screen.getByText("1 failed: true")).toBeInTheDocument();
    expect(store.hasFailed(2)).toBe(false);
    act(() => store.start(1));
    expect(screen.getByText("1 failed: false")).toBeInTheDocument();
  });

  it("reports false without a store", () => {
    render(<One id={7} />);
    expect(screen.getByText("7: false")).toBeInTheDocument();
  });
});
