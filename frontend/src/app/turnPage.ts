import { flushSync } from "react-dom";

export function turnPage(change: () => void) {
  if (!document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    change();
    return;
  }
  document.startViewTransition(() => flushSync(change));
}
