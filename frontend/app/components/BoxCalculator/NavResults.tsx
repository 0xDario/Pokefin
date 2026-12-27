import type { Currency } from "../../lib/currency";
import { formatMoney } from "../../lib/format";
import { PACK_VALUE_LABELS, packValueBandsText } from "./nav";
import type { NavResult } from "./types";

/** "10.0% below NAV". The percentage is already rounded to what is shown. */
function distanceFromNav({ premiumDiscount, premiumDiscountPercent }: NavResult): string {
  if (premiumDiscount === 0) return "At NAV";
  const side = premiumDiscount < 0 ? "below" : "above";
  const percent = Math.abs(premiumDiscountPercent);
  return `${percent === 0 ? "Less than 0.1" : percent.toFixed(1)}% ${side} NAV`;
}

/** The verdict in words, for who cannot see the banner appear. */
export const verdictText = (result: NavResult): string =>
  `${PACK_VALUE_LABELS[result.signal]}. ${distanceFromNav(result)}.`;

/** The verdict and what it is based on. */
export default function NavResults({
  navResult,
  currency,
}: {
  navResult: NavResult;
  /** The currency the result is in. */
  currency: Currency;
}) {
  const fmtPrice = (value: number) => formatMoney(value, currency);
  const { premiumDiscount } = navResult;

  return (
    <div className="bg-white rounded-xl shadow-sm overflow-hidden">
      {/* Signal Banner */}
      <div
        className={`px-4 py-4 sm:px-5 ${
          navResult.signal === "buy"
            ? "bg-emerald-50 border-b-2 border-emerald-400"
            : navResult.signal === "hold"
            ? "bg-amber-50 border-b-2 border-amber-400"
            : "bg-rose-50 border-b-2 border-rose-400"
        }`}
      >
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-3">
            <span
              className={`text-2xl font-bold ${
                navResult.signal === "buy"
                  ? "text-emerald-700"
                  : navResult.signal === "hold"
                  ? "text-amber-700"
                  : "text-rose-700"
              }`}
            >
              {PACK_VALUE_LABELS[navResult.signal]}
            </span>
            <span
              className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-bold ${
                navResult.signal === "buy"
                  ? "bg-emerald-200 text-emerald-800"
                  : navResult.signal === "hold"
                  ? "bg-amber-200 text-amber-800"
                  : "bg-rose-200 text-rose-800"
              }`}
            >
              {distanceFromNav(navResult)}
            </span>
          </div>
        </div>
        <p className="mt-2 text-xs text-slate-600">{packValueBandsText()}</p>
      </div>

      {/* Breakdown */}
      <div className="p-4 sm:p-5">
        <div className="grid gap-x-2 gap-y-1 min-[360px]:grid-cols-2 min-[360px]:gap-y-4 sm:grid-cols-4 sm:gap-4 mb-6">
          <div className="flex items-baseline justify-between min-[360px]:block">
            <span className="block text-xs text-slate-500 uppercase tracking-wide min-[360px]:mb-1">
              Pack Value
            </span>
            <span translate="no" className="text-base font-bold md:text-lg text-slate-900">
              {fmtPrice(navResult.totalPackValue)}
            </span>
          </div>
          <div className="flex items-baseline justify-between min-[360px]:block">
            <span className="block text-xs text-slate-500 uppercase tracking-wide min-[360px]:mb-1">
              Promo Value
            </span>
            <span translate="no" className="text-base font-bold md:text-lg text-slate-900">
              {fmtPrice(navResult.promoValue)}
            </span>
          </div>
          <div className="flex items-baseline justify-between min-[360px]:block">
            <span className="block text-xs text-slate-500 uppercase tracking-wide min-[360px]:mb-1">
              NAV
            </span>
            <span translate="no" className="text-base font-bold md:text-lg text-[var(--pf-pokeblue)]">
              {fmtPrice(navResult.nav)}
            </span>
          </div>
          <div className="flex items-baseline justify-between min-[360px]:block">
            <span className="block text-xs text-slate-500 uppercase tracking-wide min-[360px]:mb-1">
              Retail Price
            </span>
            <span translate="no" className="text-base font-bold md:text-lg text-slate-900">
              {fmtPrice(navResult.retailPrice)}
            </span>
          </div>
        </div>

        {/* Pack breakdown table */}
        <h3 className="text-sm font-semibold text-slate-700 mb-3">
          Pack-by-Pack Breakdown
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-xs min-[375px]:text-sm">
            <thead>
              <tr className="text-left text-xs text-slate-500 uppercase tracking-wide">
                <th className="pb-2 pr-1.5 sm:pr-4">Set</th>
                <th className="pb-2 pr-1.5 sm:pr-4 text-right">Per Pack</th>
                <th className="pb-2 pr-1.5 sm:pr-4 text-right">Qty</th>
                <th className="pb-2 text-right">Value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {navResult.packBreakdown.map((row, i) => (
                <tr key={i}>
                  <td className="py-2 pr-1.5 sm:pr-4 font-medium text-slate-900">
                    {row.setName}
                  </td>
                  <td translate="no" className="py-2 pr-1.5 sm:pr-4 text-right text-slate-600">
                    {row.perPackPrice > 0 ? fmtPrice(row.perPackPrice) : "—"}
                  </td>
                  <td className="py-2 pr-1.5 sm:pr-4 text-right text-slate-600">
                    {row.quantity}
                  </td>
                  <td translate="no" className="py-2 text-right font-semibold text-slate-900">
                    {fmtPrice(row.totalValue)}
                  </td>
                </tr>
              ))}
              {navResult.promoValue > 0 && (
                <tr>
                  <td className="py-2 pr-1.5 sm:pr-4 font-medium text-slate-900">
                    Promos / Extras
                  </td>
                  <td className="py-2 pr-1.5 sm:pr-4 text-right text-slate-600">—</td>
                  <td className="py-2 pr-1.5 sm:pr-4 text-right text-slate-600">—</td>
                  <td translate="no" className="py-2 text-right font-semibold text-slate-900">
                    {fmtPrice(navResult.promoValue)}
                  </td>
                </tr>
              )}
            </tbody>
            {/* A total also uses the Qty column: beside three label columns, a
                large amount would widen the table past a phone's screen. */}
            <tfoot>
              <tr className="border-t-2 border-slate-200">
                <td className="pt-3 pr-1.5 sm:pr-4 font-semibold text-slate-900" colSpan={2}>
                  Total NAV
                </td>
                <td translate="no" colSpan={2} className="pt-3 text-right font-bold text-[var(--pf-pokeblue)] text-sm min-[375px]:text-base">
                  {fmtPrice(navResult.nav)}
                </td>
              </tr>
              <tr>
                <td className="pt-1 pr-1.5 sm:pr-4 font-semibold text-slate-900" colSpan={2}>
                  Retail Price
                </td>
                <td translate="no" colSpan={2} className="pt-1 text-right font-bold text-slate-900 text-sm min-[375px]:text-base">
                  {fmtPrice(navResult.retailPrice)}
                </td>
              </tr>
              <tr>
                <td className="pt-1 pr-1.5 sm:pr-4 font-semibold text-slate-900" colSpan={2}>
                  {premiumDiscount > 0 ? "Premium" : premiumDiscount < 0 ? "Discount" : "Difference"}
                </td>
                <td
                  translate="no"
                  colSpan={2}
                  className={`pt-1 text-right font-bold text-sm min-[375px]:text-base ${
                    premiumDiscount > 0
                      ? "text-[var(--pf-loss-text)]"
                      : premiumDiscount < 0
                      ? "text-[var(--pf-gain-text)]"
                      : "text-slate-900"
                  }`}
                >
                  {/* A browser may break a line after a minus sign. */}
                  <span className="whitespace-nowrap">
                    {formatMoney(premiumDiscount, currency, { signed: premiumDiscount > 0 })}
                  </span>{" "}
                  <span>{`(${Math.abs(navResult.premiumDiscountPercent).toFixed(1)}%)`}</span>
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    </div>
  );
}
