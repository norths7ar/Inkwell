import { useLayoutEffect, useRef, type ComponentPropsWithRef, type ReactNode } from "react";
import "./item-browser.css";

type ItemBrowserProps = {
  heading: ReactNode;
  section: string;
  filtered: boolean;
  reveal: number;
  children: ReactNode;
};

export function ItemBrowser({ heading, section, filtered, reveal, children }: ItemBrowserProps) {
  const list = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const node = list.current;
    if (node) node.scrollTop = filtered ? 0 : (positions.current.get(section) ?? 0);
  }, [section, filtered]);

  // Opening a document locates its row; browsing a category only restores its scroll position.
  useLayoutEffect(() => {
    const node = list.current;
    const row = node?.querySelector<HTMLElement>(".browser-item.is-selected");
    if (!node || !row || !reveal) return;
    const viewport = node.getBoundingClientRect();
    const bounds = row.getBoundingClientRect();
    const top =
      viewport.top + (node.querySelector<HTMLElement>(".directory-toolbar")?.offsetHeight ?? 0);
    if (bounds.top < top) node.scrollTop += bounds.top - top;
    else if (bounds.bottom > viewport.bottom) node.scrollTop += bounds.bottom - viewport.bottom;
  }, [reveal]);

  const previousSection = useRef(section);

  useLayoutEffect(() => {
    const previous = previousSection.current;
    previousSection.current = section;
    if (previous === section || matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const animation = list.current?.animate?.(
      [
        { opacity: 0, transform: "translateX(8px)" },
        { opacity: 1, transform: "translateX(0)" },
      ],
      { duration: 180, easing: "ease-out" },
    );
    return () => animation?.cancel();
  }, [section]);

  return (
    <>
      <header className="directory-heading">{heading}</header>
      <div
        className="directory-scroll"
        ref={list}
        onScroll={(event) => {
          if (!filtered) positions.current.set(section, event.currentTarget.scrollTop);
        }}
      >
        {children}
      </div>
    </>
  );
}

type BrowserItemProps = Omit<ComponentPropsWithRef<"div">, "children" | "title"> & {
  selected: boolean;
  title: ReactNode;
  meta?: ReactNode;
  leading?: ReactNode;
  actions?: ReactNode;
  onActivate: () => void;
  triggerClassName?: string;
  titleClassName?: string;
};

export function BrowserItem({
  selected,
  title,
  meta,
  leading,
  actions,
  onActivate,
  className = "",
  triggerClassName = "",
  titleClassName = "",
  ...rowProps
}: BrowserItemProps) {
  return (
    <div
      {...rowProps}
      className={`browser-item directory-row ${className} ${selected ? "is-selected" : ""}`}
    >
      {leading}
      <button
        type="button"
        className={`directory-row-trigger ${triggerClassName}`}
        aria-current={selected ? "true" : undefined}
        onClick={onActivate}
      >
        <span className={`directory-row-title ${titleClassName}`}>{title}</span>
        {meta && <span className="directory-row-meta">{meta}</span>}
      </button>
      {actions}
    </div>
  );
}
