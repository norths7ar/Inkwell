import { flushSync } from "react-dom";

export function turnPage(change: () => void, type: "settings" | "review" | "trash" = "settings") {
  if (!document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    change();
    return;
  }
  const transition = document.startViewTransition(() => flushSync(change));
  transition.types?.add(type);
  return transition;
}
