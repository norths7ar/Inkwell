import type { ComponentPropsWithoutRef, ReactNode } from "react";
import "./item-browser.css";

export function ItemBrowser({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <>
      <header className="directory-heading">
        <span className="directory-book-title" title={title}>
          {title}
        </span>
      </header>
      <div className="directory-scroll">{children}</div>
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
