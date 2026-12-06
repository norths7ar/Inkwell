import { useRef, useState, type ReactNode } from "react";
import * as MenuPrimitive from "@radix-ui/react-dropdown-menu";
import { MenuItem, MenuSeparator } from "../../components/ui";

export type TabCloseAction = "current" | "others" | "right" | "all";

export function DocumentTabMenu({
  children,
  className,
  hasOthers,
  hasRight,
  onClose,
}: {
  children: ReactNode;
  className: string;
  hasOthers: boolean;
  hasRight: boolean;
  onClose: (action: TabCloseAction) => void;
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const tabRef = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef(false);

  function show(x: number, y: number) {
    restoreFocus.current = true;
    setPosition({ x, y });
    setOpen(true);
  }

  function select(action: TabCloseAction) {
    restoreFocus.current = false;
    onClose(action);
  }

  return (
    <MenuPrimitive.Root open={open} onOpenChange={setOpen} modal={false}>
      <div
        ref={tabRef}
        className={className}
        onContextMenu={(event) => {
          event.preventDefault();
          show(event.clientX, event.clientY);
        }}
        onKeyDown={(event) => {
          if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
            event.preventDefault();
            const rect = event.currentTarget.getBoundingClientRect();
            show(rect.left, rect.bottom);
          }
        }}
      >
        {children}
      </div>
      <MenuPrimitive.Trigger asChild>
        <button
          className="doc-tab-menu-anchor"
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          style={{ left: position.x, top: position.y }}
        />
      </MenuPrimitive.Trigger>
      <MenuPrimitive.Portal>
        <MenuPrimitive.Content
          className="menu-content"
          align="start"
          sideOffset={0}
          collisionPadding={8}
          onInteractOutside={() => {
            restoreFocus.current = false;
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (restoreFocus.current)
              tabRef.current?.querySelector<HTMLButtonElement>(".doc-tab-trigger")?.focus();
          }}
        >
          <MenuItem onSelect={() => select("current")}>关闭</MenuItem>
          <MenuItem disabled={!hasOthers} onSelect={() => select("others")}>
            关闭其他
          </MenuItem>
          <MenuItem disabled={!hasRight} onSelect={() => select("right")}>
            关闭右侧
          </MenuItem>
          <MenuSeparator />
          <MenuItem onSelect={() => select("all")}>关闭全部</MenuItem>
        </MenuPrimitive.Content>
      </MenuPrimitive.Portal>
    </MenuPrimitive.Root>
  );
}
