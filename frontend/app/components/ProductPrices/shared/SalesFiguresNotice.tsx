import RetryNotice from "../../RetryNotice";
import type { VolumeFailure } from "../hooks/useVolumeMetrics";

/** Once above a list, in place of a reason beside every missing figure. */
export default function SalesFiguresNotice({ failure }: { failure: VolumeFailure | null }) {
  if (!failure) return null;
  return <RetryNotice text="The sales figures could not be loaded." busy={failure.retrying} onRetry={failure.retry} />;
}
