import { Trash2 } from "lucide-react";
import { documents, type DocumentRoute } from "../../lib/documentKinds";
type Section = DocumentRoute | "trash";
const categories = [
  ...Object.values(documents).map(({ route, label, icon }) => [route, label, icon] as const),
  ["trash", "回收站", Trash2],
] as const;
export function ActivityRail({
  route,
  trashCount,
  onRouteChange,
}: {
  route: Section;
  trashCount: number;
  onRouteChange: (route: Section) => void;
}) {
  return (
    <nav className="activity-region" aria-label="作品导航">
      {categories.map(([key, label, Icon]) => (
        <button
          type="button"
          className="rail-action"
          key={key}
          aria-label={key === "trash" && trashCount ? "回收站（" + trashCount + "）" : label}
          aria-current={route === key ? "page" : undefined}
          title={key === "trash" ? "回收站 · " + trashCount : label}
          onClick={() => onRouteChange(key)}
        >
          <Icon size={18} strokeWidth={1.45} />
          {label}
        </button>
      ))}
    </nav>
  );
}
