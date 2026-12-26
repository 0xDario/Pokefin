import { useEffect, useRef, type RefObject } from "react";

/**
 * The page is prerendered, so its fields work before React does. React neither
 * reports nor removes what was entered until then: this hands it to `adopt`
 * when the page comes alive.
 */
export function useEarlyInput<T extends HTMLInputElement | HTMLSelectElement>(
  ref: RefObject<T | null>,
  adopt: (value: string) => void
): void {
  const adoptRef = useRef(adopt);
  useEffect(() => {
    const field = ref.current;
    if (!field) return;
    const initial =
      field instanceof HTMLSelectElement
        ? (Array.from(field.options).find((option) => option.defaultSelected)?.value ?? "")
        : field.defaultValue;
    if (field.value !== initial) adoptRef.current(field.value);
  }, [ref]);
}
