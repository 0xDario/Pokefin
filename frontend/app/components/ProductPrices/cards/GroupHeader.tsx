import ExpansionTypeBadge from "../shared/ExpansionTypeBadge";
import EraNumberBadge from "../shared/EraNumberBadge";
import { formatDateOnly } from "../../../lib/format";
import { isUpcomingRelease, releaseDateUtcMs } from "../../../lib/marketMath";

interface GroupHeaderProps {
  setName: string;
  setCode: string;
  eraNumber?: string | null;
  generation: string;
  expansionType?: string;
  /** Empty when none is announced. */
  releaseDate: string;
}

export default function GroupHeader({
  setName,
  setCode,
  eraNumber,
  generation,
  expansionType,
  releaseDate,
}: GroupHeaderProps) {
  return (
    <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="h-1.5 w-1.5 rounded-full bg-[var(--pf-pokeball)] self-center" aria-hidden />
          <h2 className="text-lg md:text-xl font-bold text-slate-900 tracking-tight">
            {setName}
          </h2>
          <EraNumberBadge eraNumber={eraNumber} className="self-center" />
        </div>
        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
          {generation}
        </span>
        <span className="text-[11px] font-mono text-slate-600">{setCode}</span>
        {expansionType && <ExpansionTypeBadge type={expansionType} />}
      </div>

      {/* The page can have been made on the day before the release. */}
      {releaseDateUtcMs(releaseDate) !== null && (
        <span suppressHydrationWarning className="text-xs text-slate-500">
          {isUpcomingRelease(releaseDate) ? "Releases" : "Released"}{" "}
          <span className="font-semibold text-slate-700">{formatDateOnly(releaseDate)}</span>
        </span>
      )}
    </div>
  );
}
