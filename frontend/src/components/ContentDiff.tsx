import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { diffChars, diffLines, type Change } from "diff";
import { Button } from "./ui";

type Side = "before" | "after";

function linesOf(value: string): string[] {
  return value.split(/(?<=\n)/).filter(Boolean);
}

function compare(
  before: string,
  after: string,
): { parts: Change[]; timedOut: boolean; equal: boolean } {
  if (before === after) {
    return {
      parts: [{ value: before, added: false, removed: false, count: linesOf(before).length }],
      timedOut: false,
      equal: true,
    };
  }
  const parts = diffLines(before, after, { timeout: 50 });
  return {
    parts: parts ?? [
      { value: before, removed: true, added: false, count: linesOf(before).length },
      { value: after, added: true, removed: false, count: linesOf(after).length },
    ],
    timedOut: parts === undefined,
    equal: false,
  };
}

function pairedLines(oldValue: string, newValue: string, side: Side, key: number): ReactNode[] {
  const oldLines = linesOf(oldValue);
  const newLines = linesOf(newValue);
  const paired = Math.min(oldLines.length, newLines.length);
  const nodes: ReactNode[] = [];
  const sideLines = side === "before" ? oldLines : newLines;

  for (let line = 0; line < sideLines.length; line += 1) {
    const value = sideLines[line] ?? "";
    const oldLine = oldLines[line] ?? "";
    const newLine = newLines[line] ?? "";
    const parts =
      line < paired && Math.max(oldLine.trim().length, newLine.trim().length) >= 12
        ? diffChars(oldLine, newLine, { timeout: 50 })
        : undefined;
    nodes.push(
      parts ? (
        <span
          key={`${key}-${line}`}
          className={`diff-line-changed-${side === "before" ? "old" : "new"}`}
        >
          {parts
            .filter((part) => (side === "before" ? !part.added : !part.removed))
            .map((part, index) => (
              <span
                key={index}
                className={part.added ? "diff-added" : part.removed ? "diff-removed" : undefined}
              >
                {part.value}
              </span>
            ))}
        </span>
      ) : (
        <span key={`${key}-${line}`} className={side === "before" ? "diff-removed" : "diff-added"}>
          {value}
        </span>
      ),
    );
  }
  return nodes;
}

export function ContentDiff({
  before,
  after,
  mode,
  beforeLabel = "提出建议时的内容",
  afterLabel = "待采用版本",
}: {
  before: string;
  after: string;
  mode: "split" | "unified";
  beforeLabel?: string;
  afterLabel?: string;
}) {
  const comparison = useMemo(() => compare(before, after), [before, after]);
  const areaRef = useRef<HTMLDivElement>(null);
  const beforeRef = useRef<HTMLPreElement>(null);
  const afterRef = useRef<HTMLPreElement>(null);
  const [expansion, setExpansion] = useState<{
    comparison: typeof comparison;
    indices: Set<number>;
  } | null>(null);

  useEffect(() => {
    const area = areaRef.current;
    const left = beforeRef.current;
    const right = afterRef.current;
    if (!area || !left || !right) return;
    const columns = [left, right];

    function scrollTogether(event: WheelEvent) {
      const target = event.target;
      if (!(target instanceof Node) || event.ctrlKey || event.shiftKey) return;
      if (columns.some((column) => column.contains(target))) return;
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      if (!columns.some((column) => column.scrollHeight > column.clientHeight)) return;

      event.preventDefault();
      for (const column of columns) {
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? column.clientHeight : 1;
        column.scrollTop += event.deltaY * unit;
      }
    }

    area.addEventListener("wheel", scrollTogether, { passive: false });
    return () => area.removeEventListener("wheel", scrollTogether);
  }, [mode]);

  function unchanged(part: Change, index: number, side?: Side) {
    const lines = linesOf(part.value);
    // Retain three lines beside every change. With no changes, keep both ends.
    const leading = index > 0 || comparison.equal ? 3 : 0;
    const trailing = index < comparison.parts.length - 1 || comparison.equal ? 3 : 0;
    const hiddenCount = lines.length - leading - trailing;
    if (hiddenCount <= 3) return <span key={index}>{part.value}</span>;
    const expanded = expansion?.comparison === comparison && expansion.indices.has(index);
    const label = `${expanded ? "收起" : "展开"} ${hiddenCount} 行未修改内容`;
    return (
      <span key={index}>
        {lines.slice(0, leading).join("")}
        <Button
          variant="ghost"
          size="compact"
          className="diff-context-toggle"
          aria-label={side ? `${side === "before" ? beforeLabel : afterLabel}：${label}` : label}
          aria-expanded={expanded}
          onClick={() => {
            const indices = new Set(expansion?.comparison === comparison ? expansion.indices : []);
            if (expanded) indices.delete(index);
            else indices.add(index);
            setExpansion({ comparison, indices });
          }}
        >
          {label}
        </Button>
        {expanded && lines.slice(leading, lines.length - trailing).join("")}
        {trailing > 0 && lines.slice(-trailing).join("")}
      </span>
    );
  }

  function renderSide(side: Side) {
    const nodes: ReactNode[] = [];
    for (let index = 0; index < comparison.parts.length; index += 1) {
      const part = comparison.parts[index];
      if (!part) continue;
      const next = comparison.parts[index + 1];
      if (!comparison.timedOut && part.removed && next?.added) {
        nodes.push(...pairedLines(part.value, next.value, side, index));
        index += 1;
      } else if (!part.added && !part.removed) {
        nodes.push(unchanged(part, index, side));
      } else if (side === "before" ? part.removed : part.added) {
        nodes.push(
          <span key={index} className={part.added ? "diff-added" : "diff-removed"}>
            {part.value}
          </span>,
        );
      }
    }
    return nodes;
  }

  const notices = (
    <>
      {comparison.timedOut && (
        <p className="muted" role="status">
          差异计算未完成，以下展示完整的旧稿和新稿。
        </p>
      )}
      {comparison.equal && <p className="muted">正文没有变化。</p>}
    </>
  );

  if (mode === "split") {
    return (
      <div className="review-diff-area" ref={areaRef}>
        <div className="pending-legend-row">
          <span className="pending-legend-label">正文对照</span>
          <div className="pending-legend-pills">
            <span className="legend-pill legend-pill-added">新增</span>
            <span className="legend-pill legend-pill-removed">删除</span>
          </div>
        </div>
        {notices}
        <div className="diff-grid review-diff-grid">
          <div className="diff-before">
            <h4>{beforeLabel}</h4>
            <pre ref={beforeRef} aria-label={beforeLabel} tabIndex={0}>
              {before ? renderSide("before") : "（空）"}
            </pre>
          </div>
          <div className="diff-after">
            <h4>{afterLabel}</h4>
            <pre ref={afterRef} aria-label={afterLabel} tabIndex={0}>
              {after ? renderSide("after") : "（空）"}
            </pre>
          </div>
        </div>
      </div>
    );
  }

  return (
    <>
      {notices}
      <pre className="revision-diff-pre" aria-label="正文差异">
        {!before && !after
          ? "（空白）"
          : comparison.parts.map((part, index) =>
              !part.added && !part.removed ? (
                unchanged(part, index)
              ) : (
                <span key={index} className={part.added ? "diff-added" : "diff-removed"}>
                  {part.value}
                </span>
              ),
            )}
      </pre>
    </>
  );
}
