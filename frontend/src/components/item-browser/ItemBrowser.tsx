import { Component, createRef, type ComponentPropsWithoutRef, type ReactNode } from "react";
import "./item-browser.css";

type DirectoryProps = { section: string | null; children: ReactNode };
type Snapshot = { layer: HTMLElement; scrollTop: number; opacity: string };

// Snapshot before React updates the list, keeping a single live tree for focus and chat portals.
class DirectoryContent extends Component<DirectoryProps> {
  private list = createRef<HTMLDivElement>();
  private cancelTransition?: () => void;

  getSnapshotBeforeUpdate(previous: DirectoryProps): Snapshot | null {
    const list = this.list.current;
    if (
      !previous.section ||
      !this.props.section ||
      previous.section === this.props.section ||
      !list?.animate ||
      matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return null;

    const layer = list.cloneNode(true);
    if (!(layer instanceof HTMLElement)) return null;
    layer.inert = true;
    layer.setAttribute("aria-hidden", "true");
    layer.classList.add("directory-outgoing");
    layer.querySelectorAll("[id]").forEach((element) => element.removeAttribute("id"));
    const { opacity, transform } = getComputedStyle(list);
    layer.style.transform = transform;
    return { layer, scrollTop: list.scrollTop, opacity };
  }

  componentDidUpdate(previous: DirectoryProps, _state: unknown, snapshot: Snapshot | null) {
    if (previous.section === this.props.section) return;
    this.cancelTransition?.();
    const list = this.list.current;
    if (!list || !snapshot) return;

    const { layer, scrollTop, opacity } = snapshot;
    list.before(layer);
    layer.scrollTop = scrollTop;
    const fade = layer.animate([{ opacity }, { opacity: 0 }], {
      duration: 160,
      easing: "ease-out",
      fill: "forwards",
    });
    const enter = list.animate(
      [
        { opacity: 0, transform: "translateX(8px)" },
        { opacity: 1, transform: "translateX(0)" },
      ],
      { duration: 180, easing: "ease-out" },
    );
    this.cancelTransition = () => {
      enter.onfinish = null;
      enter.cancel();
      fade.cancel();
      layer.remove();
      this.cancelTransition = undefined;
    };
    enter.onfinish = this.cancelTransition;
  }

  componentWillUnmount() {
    this.cancelTransition?.();
  }

  render() {
    return (
      <div className="directory-scroll" ref={this.list}>
        {this.props.children}
      </div>
    );
  }
}

export function ItemBrowser({ title, section, children }: DirectoryProps & { title?: string }) {
  return (
    <>
      <header className="directory-heading">
        <span className="directory-book-title" title={title}>
          {title}
        </span>
      </header>
      <DirectoryContent section={section}>{children}</DirectoryContent>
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
