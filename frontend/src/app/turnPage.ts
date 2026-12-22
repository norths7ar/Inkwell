import { flushSync } from "react-dom";

export function turnPage(change: () => void, type: "settings" | "review" | "trash" = "settings") {
  if (
    !document.startViewTransition ||
    !CSS.supports("selector(:active-view-transition-type(incoming))") ||
    matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    change();
    return;
  }
  const transition = document.startViewTransition({
    types: [type, "outgoing"],
    update() {
      transition.types.delete("outgoing");
      transition.types.add("incoming");
      flushSync(change);
    },
  });
  return transition;
}
