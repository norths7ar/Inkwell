import { useLayoutEffect, useRef, type ComponentPropsWithoutRef, type ReactNode } from "react";
import "./item-browser.css";

type ItemBrowserProps = { title?: string; section: string | null; children: ReactNode };

export function ItemBrowser({ title, section, children }: ItemBrowserProps) {
  const list = useRef<HTMLDivElement>(null);
  const previousSection = useRef(section);

  useLayoutEffect(() => {
    const previous = previousSection.current;
    previousSection.current = section;
    if (
      !previous ||
      !section ||
      previous === section ||
      matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;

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
      <header className="directory-heading">
        <span className="directory-book-title" title={title}>
          {title}
        </span>
      </header>
      <div className="directory-scroll" ref={list}>
        {children}
      </div>
    </>
  );
}

type BrowserItemProps = Omit<ComponentPropsWithoutRef<"div">, "children" | "title"> & {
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
