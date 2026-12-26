import { fireEvent } from "@testing-library/react";

/**
 * A pointer event of a mouse or a finger. jsdom has no PointerEvent, and React
 * reads "enter" and "leave" from "over" and "out".
 */
export function pointer(type: "pointerover" | "pointerout" | "pointerdown", element: Element, pointerType = "mouse") {
  const event = new MouseEvent(type, { bubbles: true });
  Object.defineProperty(event, "pointerType", { value: pointerType });
  fireEvent(element, event);
}
