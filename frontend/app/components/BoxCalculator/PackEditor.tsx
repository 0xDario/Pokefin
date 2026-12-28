"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import type { Currency } from "../../lib/currency";
import { formatInteger, formatMoney } from "../../lib/format";
import { QUANTITY_MAX, RECIPE_PACKS_MAX } from "../../lib/validation";
import { scrollInstead } from "../ui/scrollInstead";
import type { useBoosterPackPrices } from "./hooks/useBoosterBoxPrices";
import { useEarlyInput } from "./hooks/useEarlyInput";
import { packAmounts } from "./nav";
import { parseQuantity } from "./recipeForm";
import type { NamedPack, PackEntry } from "./types";

interface PackEditorProps {
  packs: NamedPack[];
  prices: ReturnType<typeof useBoosterPackPrices>;
  /** A pack price in `currency`, or null without an exchange rate. */
  convertPrice: (usd: number) => number | null;
  currency: Currency;
  /** `countedSetId`: the set whose number of packs was changed, to be read out. */
  onChange: (change: (packs: PackEntry[]) => PackEntry[], countedSetId?: number) => void;
}

const STEP_BUTTON =
  "w-8 h-9 sm:w-9 flex items-center justify-center rounded bg-slate-200 hover:bg-slate-300 aria-disabled:cursor-default aria-disabled:opacity-40 text-sm font-bold text-slate-700 transition-colors";

/** The packs in the box, and the form that adds one. */
export default function PackEditor({
  packs,
  prices,
  convertPrice,
  currency,
  onChange,
}: PackEditorProps) {
  const { sets, untracked, loading, error, reload, getPackPrice } = prices;
  const fieldId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const setRef = useRef<HTMLSelectElement>(null);
  const quantityRef = useRef<HTMLInputElement>(null);
  const [setId, setSetId] = useState("");
  // Text, so that the field can be emptied and typed again.
  const [quantity, setQuantity] = useState("1");
  const [problem, setProblem] = useState<string | null>(null);
  // A double click on "Add Packs" sends the form, emptied by the first click, a second time.
  const addedAt = useRef(Number.NEGATIVE_INFINITY);
  useEarlyInput(setRef, setSetId);
  useEarlyInput(quantityRef, setQuantity);

  /** What the breakdown below shows for them, too. */
  const priceText = (usd: number, quantity = 1) =>
    formatMoney(packAmounts(usd, quantity, convertPrice)?.total, currency);

  const add = (setId: string, quantity: string, alreadyAdded?: Map<number, number>) => {
    const set = sets.find((s) => String(s.id) === setId);
    if (!set) {
      if (performance.now() - addedAt.current > 500) setProblem("Select a set first.");
      return;
    }
    const wanted = parseQuantity(quantity);
    const added = wanted - (alreadyAdded?.get(set.id) ?? 0);
    const existing = packs.find((pack) => pack.setId === set.id);
    if (added + (existing?.quantity ?? 0) > QUANTITY_MAX) {
      setProblem(`A recipe can hold up to ${formatInteger(QUANTITY_MAX)} packs of one set.`);
      return;
    }
    if (!existing && packs.length >= RECIPE_PACKS_MAX) {
      setProblem(`A recipe can hold up to ${RECIPE_PACKS_MAX} different sets.`);
      return;
    }
    alreadyAdded?.set(set.id, wanted);
    addedAt.current = performance.now();
    onChange(
      (current) =>
        current.some((pack) => pack.setId === set.id)
          ? current.map((pack) =>
              pack.setId === set.id ? { ...pack, quantity: pack.quantity + added } : pack
            )
          : [...current, { id: crypto.randomUUID(), setId: set.id, quantity: added }],
      set.id
    );
    setSetId("");
    setQuantity("1");
    setProblem(null);
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    add(setId, quantity);
  };
  // Only for a press before the scripts are ready. With a function here, React
  // holds that press back and hands it over once the page is live; the browser
  // would send the form instead, and load the page again without the visitor's
  // recipe and without the shared link. Nothing happens on the screen until
  // then, so a second press for the same set is the same press.
  const early = useRef(new Map<number, number>());
  const addEarly = (fields: FormData) =>
    add(String(fields.get("set") ?? ""), String(fields.get("quantity") ?? ""), early.current);

  // At a limit its button stays pressable and does nothing: switched off, it
  // would drop the keyboard focus.
  const setPackQuantity = ({ id, setId }: NamedPack, next: number) => {
    if (next < 1 || next > QUANTITY_MAX) return;
    onChange(
      (current) => current.map((pack) => (pack.id === id ? { ...pack, quantity: next } : pack)),
      setId
    );
  };

  const removePack = (id: string) => {
    onChange((current) => current.filter((pack) => pack.id !== id));
    // The button that had the focus is gone.
    headingRef.current?.focus();
  };

  return (
    <div className="bg-white rounded-xl shadow-sm p-4 sm:p-5">
      <h2 ref={headingRef} tabIndex={-1} className="text-base font-semibold text-slate-900 mb-4 focus:outline-hidden">
        Booster Packs
      </h2>

      {error && (
        <p role="alert" className="mb-4 text-sm text-rose-600">
          We could not load the booster pack prices.{" "}
          <button
            type="button"
            onClick={() => {
              reload();
              // This button goes away with the error.
              headingRef.current?.focus();
            }}
            className="underline"
          >
            Try again
          </button>
        </p>
      )}

      <form onSubmit={handleSubmit} action={addEarly} className="flex flex-col sm:flex-row gap-3">
        <label htmlFor={`${fieldId}-set`} className="sr-only">
          Booster pack set
        </label>
        <select
          ref={setRef}
          id={`${fieldId}-set`}
          name="set"
          autoComplete="off"
          value={setId}
          onChange={(e) => {
            setSetId(e.target.value);
            setProblem(null);
          }}
          className="min-w-0 flex-1 px-3 py-2 rounded-lg border border-slate-300 bg-white text-slate-900 text-sm focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:border-[var(--pf-pokeblue)] focus:outline-hidden"
        >
          <option value="">{loading ? "Loading the sets…" : "Select a set…"}</option>
          {sets.map((s) => {
            const price = getPackPrice(s.id);
            return (
              <option key={s.id} value={s.id}>
                {`${s.name} · ${price === null ? "No price" : `${priceText(price)}/pack`}`}
              </option>
            );
          })}
        </select>

        <div className="flex items-center gap-2">
          <label htmlFor={`${fieldId}-qty`} className="text-sm text-slate-600 whitespace-nowrap">Qty:</label>
          <input
            ref={quantityRef}
            id={`${fieldId}-qty`}
            name="quantity"
            type="number"
            autoComplete="off"
            min={1}
            max={QUANTITY_MAX}
            value={quantity}
            onChange={(e) => {
              setQuantity(e.target.value);
              setProblem(null);
            }}
            onBlur={() => setQuantity(String(parseQuantity(quantity)))}
            onWheel={scrollInstead}
            className="w-20 px-3 py-2 rounded-lg border border-slate-300 bg-white text-slate-900 text-sm focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:border-[var(--pf-pokeblue)] focus:outline-hidden"
          />
          <button
            type="submit"
            className="px-4 py-2 text-sm font-medium bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg transition-colors whitespace-nowrap"
          >
            Add Packs
          </button>
        </div>
      </form>
      {problem && (
        <p role="alert" className="mt-2 text-sm text-rose-600">
          {problem}
        </p>
      )}
      {sets.length > 0 && (
        <p className="mt-2 text-xs text-slate-500">
          {`Set not in the list? We have no booster pack price for it${
            untracked.length > 0 ? ` (${untracked.map((set) => set.name).join(", ")} and a few others)` : ""
          }. Add what its packs are worth to Promo / Extras.`}
        </p>
      )}

      {/* Pack list */}
      {packs.length === 0 ? (
        <p className="text-sm text-slate-500 italic py-4 mt-2 text-center">
          Add booster packs from the dropdown above to build your recipe.
        </p>
      ) : (
        <div className="mt-4 space-y-2">
          {packs.map((pack) => {
            const packPrice = getPackPrice(pack.setId);
            return (
              <div
                key={pack.id}
                className="flex flex-col gap-2 p-2.5 sm:p-3 rounded-lg bg-slate-50 border border-slate-200 sm:flex-row sm:items-center sm:gap-3"
              >
                <div className="min-w-0 sm:flex-1">
                  <span className="text-sm font-medium text-slate-900">{pack.setName}</span>
                  {packPrice !== null ? (
                    <span className="text-xs text-slate-500 ml-2">{`${priceText(packPrice)}/pack`}</span>
                  ) : loading ? (
                    <span className="text-xs text-slate-500 ml-2">Loading the price…</span>
                  ) : (
                    <span className="text-xs text-rose-700 ml-2">
                      {error ? "Price not loaded" : "No price data"}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 sm:flex-nowrap sm:gap-3">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setPackQuantity(pack, pack.quantity - 1)}
                      aria-label={`Decrease ${pack.setName} quantity`}
                      aria-disabled={pack.quantity <= 1}
                      className={STEP_BUTTON}
                    >
                      -
                    </button>
                    <span className="min-w-8 text-center text-sm font-medium text-slate-900">
                      {pack.quantity}
                    </span>
                    <button
                      type="button"
                      onClick={() => setPackQuantity(pack, pack.quantity + 1)}
                      aria-label={`Increase ${pack.setName} quantity`}
                      aria-disabled={pack.quantity >= QUANTITY_MAX}
                      className={STEP_BUTTON}
                    >
                      +
                    </button>
                  </div>
                  <span translate="no" className="shrink-0 text-sm font-semibold text-slate-900 ml-auto text-right sm:min-w-20">
                    {/* "--", not 0: the row already says that there is no price. */}
                    {packPrice === null ? "--" : priceText(packPrice, pack.quantity)}
                  </span>
                  <button
                    type="button"
                    onClick={() => removePack(pack.id)}
                    className="text-slate-500 hover:text-[var(--pf-loss)] p-2 rounded transition-colors sm:p-2.5"
                    title="Remove"
                    aria-label={`Remove ${pack.setName}`}
                  >
                    <svg aria-hidden="true" className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
