import { formatInteger } from "../../../../lib/format";
import { nameInFile } from "./ImportRow";
import type { ImportPreviewState } from "./useImportPreview";

/** How the import ended, with every row that failed and why. */
export default function ImportSummary({ result }: { result: ImportPreviewState["result"] }) {
  const { imported, failed, total } = result;
  const holdings = `${formatInteger(imported)} ${imported === 1 ? "holding" : "holdings"}`;
  const isClean = failed.length === 0;
  const figures = [
    { label: "Imported", value: imported, tone: "bg-emerald-50 text-emerald-700" },
    { label: "Skipped", value: total - imported - failed.length, tone: "bg-slate-50 text-slate-600" },
    { label: "Failed", value: failed.length, tone: isClean ? "bg-slate-50 text-slate-600" : "bg-rose-50 text-rose-700" },
  ];

  return (
    <div className="space-y-6">
      <div className="py-4 text-center">
        <h3 className="mb-2 text-xl font-semibold text-slate-900">
          {isClean ? "Import complete" : imported > 0 ? "Some rows were not imported" : "Nothing was imported"}
        </h3>
        {imported > 0 && <p className="text-slate-600">{holdings} added to your portfolio.</p>}
      </div>

      <dl className="grid grid-cols-3 gap-3 text-center">
        {figures.map(({ label, value, tone }) => (
          <div key={label} className={`flex flex-col-reverse rounded-lg p-3 ${tone}`}>
            <dt className="text-sm">{label}</dt>
            <dd className="text-2xl font-bold">{formatInteger(value)}</dd>
          </div>
        ))}
      </dl>

      {!isClean && (
        <section>
          <h4 className="mb-2 text-sm font-semibold text-slate-900">Rows that failed</h4>
          <ul className="space-y-2">
            {failed.map(({ item, reason }) => (
              <li key={item.id} className="break-words rounded-lg bg-rose-50 p-3 text-sm">
                <p className="font-medium text-slate-900">
                  Row {item.line}: {nameInFile(item)}
                </p>
                <p className="text-rose-700">{reason}</p>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
