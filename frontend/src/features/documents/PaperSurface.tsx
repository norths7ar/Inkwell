import { useLayoutEffect, useRef, useState } from "react";

// The tab projection and page share one outline, so no shadow crosses their join.
export function PaperSurface({ documentKey }: { documentKey: string }) {
  const svg = useRef<SVGSVGElement>(null);
  const [path, setPath] = useState("");

  useLayoutEffect(() => {
    const region = svg.current?.parentElement;
    const toolbar = region?.querySelector(".editor-panel > .panel-toolbar");
    const viewport = toolbar?.querySelector(".doc-tabs-bar");
    const strip = viewport?.querySelector(".document-tab-strip");
    if (!region || !toolbar || !viewport || !strip) return;

    const measure = () => {
      const box = region.getBoundingClientRect();
      const toolbarBox = toolbar.getBoundingClientRect();
      const stripBox = viewport.getBoundingClientRect();
      const active = strip.querySelector(".doc-tab.is-active")?.getBoundingClientRect();
      const left = 4;
      const right = box.width - 4;
      const top = toolbarBox.bottom - box.top;
      const bottom = box.height - 8;
      const radius = 8;

      if (right - left < radius * 2 || bottom - top < radius * 2) {
        setPath("");
        return;
      }

      let upper = `M ${left + radius} ${top}`;
      if (active) {
        const a = Math.max(left + radius + 4, active.left - box.left, stripBox.left - box.left);
        const b = Math.min(right - radius - 4, active.right - box.left, stripBox.right - box.left);
        const tabTop = Math.max(active.top, toolbarBox.top + 5) - box.top;
        if (b - a > 20 && top - tabTop >= 12) {
          upper += ` H ${a - 3} Q ${a} ${top} ${a} ${top - 3} V ${tabTop + 7} Q ${a} ${tabTop} ${a + 7} ${tabTop} H ${b - 7} Q ${b} ${tabTop} ${b} ${tabTop + 7} V ${top - 3} Q ${b} ${top} ${b + 3} ${top}`;
        }
      }
      setPath(
        `${upper} H ${right - radius} Q ${right} ${top} ${right} ${top + radius} V ${bottom - radius} Q ${right} ${bottom} ${right - radius} ${bottom} H ${left + radius} Q ${left} ${bottom} ${left} ${bottom - radius} V ${top + radius} Q ${left} ${top} ${left + radius} ${top} Z`,
      );
    };

    const observer = new ResizeObserver(measure);
    const observeTabs = () => {
      observer.disconnect();
      observer.observe(region);
      observer.observe(toolbar);
      observer.observe(viewport);
      observer.observe(strip);
      strip.querySelectorAll(".doc-tab").forEach((tab) => observer.observe(tab));
      measure();
    };
    const mutation = new MutationObserver(observeTabs);
    observeTabs();
    mutation.observe(strip, { childList: true });
    viewport.addEventListener("scroll", measure, { passive: true });
    return () => {
      observer.disconnect();
      mutation.disconnect();
      viewport.removeEventListener("scroll", measure);
    };
  }, [documentKey]);

  return (
    <svg ref={svg} className="paper-silhouette" aria-hidden="true" focusable="false">
      <path d={path} />
    </svg>
  );
}
