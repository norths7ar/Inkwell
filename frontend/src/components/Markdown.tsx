import type { PhrasingContent, Root } from "mdast";
import { memo } from "react";
import ReactMarkdown from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { visit } from "unist-util-visit";

// Preserve the existing <u> notation without enabling arbitrary HTML rendering.
function remarkUnderline() {
  function underline(children: PhrasingContent[]) {
    for (let start = 0; start < children.length; start++) {
      const node = children[start];
      if (node?.type !== "html" || node.value !== "<u>") continue;
      const end = children.findIndex(
        (item, index) => index > start && item.type === "html" && item.value === "</u>",
      );
      if (end === -1) continue;
      children.splice(start, end - start + 1, {
        type: "emphasis",
        data: { hName: "u" },
        children: children.slice(start + 1, end),
      });
    }
  }

  return (tree: Root) => {
    visit(tree, (node) => {
      switch (node.type) {
        case "paragraph":
        case "heading":
        case "tableCell":
        case "emphasis":
        case "strong":
        case "delete":
        case "link":
        case "linkReference":
          underline(node.children);
      }
    });
  };
}

const remarkPlugins = [remarkGfm, remarkBreaks, remarkUnderline];

export const Markdown = memo(function Markdown({
  content,
  className,
}: {
  content: string;
  className?: string;
}) {
  return (
    <div className={`md-prose ${className ?? ""}`.trim()}>
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        components={{
          table: ({ children }) => (
            <div className="md-table-wrap">
              <table>{children}</table>
            </div>
          ),
          a: ({ href, title, id, children }) => (
            <a
              href={href}
              title={title}
              id={id}
              target={href?.startsWith("#") ? undefined : "_blank"}
              rel="noopener noreferrer"
            >
              {children}
            </a>
          ),
          // Chat has no image-loading feature; keep image notation readable as before.
          img: ({ node, alt }) => {
            const start = node?.position?.start.offset;
            const end = node?.position?.end.offset;
            return start !== undefined && end !== undefined ? content.slice(start, end) : alt;
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
});
