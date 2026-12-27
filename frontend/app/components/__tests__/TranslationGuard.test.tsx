import { render, screen } from "@testing-library/react";

const native = { removeChild: Node.prototype.removeChild, insertBefore: Node.prototype.insertBefore };
const restore = () => void Object.assign(Node.prototype, native);
let installTranslationGuard: () => void;
beforeAll(async () => {
  // Loading it is enough to install it, as in the layout.
  ({ installTranslationGuard } = await import("../TranslationGuard"));
  expect(Node.prototype.removeChild).not.toBe(native.removeChild);
  restore();
});
afterEach(restore);

/** As Chrome does it, see e2e/translate.mjs. */
function translate(root: Node) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  for (const text of texts) {
    const font = document.createElement("font");
    font.textContent = text.data;
    text.replaceWith(font);
  }
}

/** Breaks the rule on purpose: a bare "s", and an element that comes in front of a bare text. */
function Careless({ count }: { count: number }) {
  return (
    <main>
      <p>
        {count} holding{count !== 1 && "s"}
      </p>
      <p>
        {count === 1 && <b>Only</b>}
        one more
      </p>
    </main>
  );
}

function changeAfterTranslation() {
  const { rerender } = render(<Careless count={2} />);
  translate(screen.getByRole("main"));
  rerender(<Careless count={1} />);
}

describe("the guard for translated pages", () => {
  it("keeps the page that React would lose without it", () => {
    const quiet = jest.spyOn(console, "error").mockImplementation(() => {});
    expect(changeAfterTranslation).toThrow();
    quiet.mockRestore();
    document.body.innerHTML = "";

    installTranslationGuard();
    expect(changeAfterTranslation).not.toThrow();
    expect(screen.getByRole("main")).toHaveTextContent("one more");
    expect(screen.getByText("Only")).toBeInTheDocument();
  });

  it("removes and inserts beside a node that was moved into another element", () => {
    installTranslationGuard();
    const parent = document.createElement("p");
    parent.innerHTML = "<font><b>moved</b></font><i>last</i>";
    const moved = parent.querySelector("b")!;
    parent.insertBefore(document.createElement("u"), moved);
    expect(parent.innerHTML).toBe("<u></u><font><b>moved</b></font><i>last</i>");
    expect(parent.removeChild(moved)).toBe(moved);
    expect(parent.innerHTML).toBe("<u></u><font></font><i>last</i>");
  });

  it("changes nothing else", () => {
    installTranslationGuard();
    const parent = document.createElement("p");
    parent.innerHTML = "<b></b><i></i>";
    const [first, last] = Array.from(parent.children);
    parent.insertBefore(last, first);
    parent.insertBefore(document.createElement("u"), null);
    parent.removeChild(first);
    expect(parent.innerHTML).toBe("<i></i><u></u>");
    expect(() => parent.removeChild(null as unknown as Node)).toThrow(TypeError);
  });
});
