import { useMemo, useState } from "react";
import { diffLines, type Change } from "diff";
import { Button } from "./ui";

export function ContentDiff({ before, after }: { before: string; after: string }) {
  const parts = useMemo(() => diffLines(before, after, { timeout: 50 }), [before, after]);
  const [expansion, setExpansion] = useState<{
    parts: Change[];
    indices: Set<number>;
  } | null>(null);

  if (!parts) {
    return (
      <>
        <p className="muted" role="status">
          差异计算未完成，以下依次展示历史版本和当前正文的全文。
        </p>
        <pre className="revision-diff-pre" aria-label="历史正文">
          <span className="diff-removed">{before}</span>
        </pre>
        <pre className="revision-diff-pre" aria-label="当前正文">
          <span className="diff-added">{after}</span>
        </pre>
      </>
    );
  }

  const unchanged = (part: Change, index: number) => {
    const lines = part.value.split(/(?<=\n)/).filter(Boolean);
    const leading = index > 0 ? 3 : 0;
    const trailing = index < parts.length - 1 ? 3 : 0;
    const hiddenCount = lines.length - leading - trailing;
    if (hiddenCount <= 3) return <span key={index}>{part.value}</span>;
    const expanded = expansion?.parts === parts && expansion.indices.has(index);
    const label = `${expanded ? "收起" : "展开"} ${hiddenCount} 行未修改内容`;
    return (
      <span key={index}>
        {lines.slice(0, leading).join("")}
        <Button
          variant="ghost"
          size="compact"
          className="diff-context-toggle"
          aria-expanded={expanded}
          onClick={() => {
            const indices = new Set(expansion?.parts === parts ? expansion.indices : []);
            if (expanded) indices.delete(index);
            else indices.add(index);
            setExpansion({ parts, indices });
          }}
        >
          {label}
        </Button>
        {expanded && lines.slice(leading, lines.length - trailing).join("")}
        {trailing > 0 && lines.slice(-trailing).join("")}
      </span>
    );
  };

  return (
    <>
      <p className="muted">相对此版本，当前正文的新增以绿色标出，删除以红色标出。</p>
      <pre className="revision-diff-pre" aria-label="正文差异">
        {parts.map((part, index) =>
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
