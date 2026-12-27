import type { WheelEvent } from "react";

/**
 * For `onWheel` of every number field. The wheel over a focused one changes its
 * number instead of scrolling, and the focus is often there, right under the
 * pointer. Without the focus, the wheel scrolls.
 */
export const scrollInstead = (e: WheelEvent<HTMLInputElement>) => e.currentTarget.blur();
