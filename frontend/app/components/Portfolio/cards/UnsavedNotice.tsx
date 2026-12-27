import type { RefObject } from "react";
import { holdingName, purchaseName } from "../../../lib/portfolio";
import type { UnsavedChange } from "../../../lib/portfolioMemory";
import PageNotice, { NOTICE_BUTTON } from "../shared/PageNotice";

const nameOf = (change: UnsavedChange): string =>
  change.kind === "add"
    ? `${change.values.quantity} × ${holdingName({ products: change.product })}`
    : purchaseName(change.holding);

/** What was not saved, by name: the dialog about it is gone. */
function unsavedText(change: UnsavedChange): string {
  const name = nameOf(change);
  if (change.reason !== "unclear") {
    const what = {
      add: "This holding was not added",
      edit: "Your changes to this holding were not saved",
      delete: "This holding was not deleted",
    }[change.kind];
    return `${what}: ${name}. ${change.message}`;
  }
  return {
    add: `We got no clear answer, so this holding may not have been added: ${name}. Open the form and save it again without changes: it will not be added twice.`,
    edit: `We got no clear answer, so your changes to this holding may not have been saved: ${name}. Check it below, or open the form and save them again.`,
    delete: `We got no clear answer, so this holding may not have been deleted: ${name}. If it is still in the list, try again.`,
  }[change.kind];
}

interface UnsavedNoticeProps {
  change: UnsavedChange;
  /** Open the dialog again, as it would be if it had stayed open. */
  onOpen: () => void;
  onClose: () => void;
  focusNext: RefObject<HTMLElement | null>;
}

/** On the page, for a change that failed after its dialog was closed or the page was left. */
export default function UnsavedNotice({ change, onOpen, onClose, focusNext }: UnsavedNoticeProps) {
  return (
    <PageNotice text={unsavedText(change)} focusNext={focusNext}>
      {change.reason !== "gone" && (
        <button type="button" onClick={onOpen} className={NOTICE_BUTTON}>
          <span>{change.kind === "delete" ? "Try Again" : "Open the form"}</span>
          {/* There can be several of these notices. */}
          <span className="sr-only">{` for ${nameOf(change)}`}</span>
        </button>
      )}
      <button type="button" onClick={onClose} className={NOTICE_BUTTON}>
        Close<span className="sr-only"> this message</span>
      </button>
    </PageNotice>
  );
}
