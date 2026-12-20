import { useEffect, useState, type ReactNode } from "react";
import { BookOpen, FileCheck2, MessageCircle } from "lucide-react";
import { z } from "zod";
import { request } from "../../lib/api";
import { ShowcaseContent } from "./ShowcaseContent";
import type { ShowcaseContext } from "./types";
import type { Destination } from "../../app/useSceneTransition";

const activitySchema = z.object({
  document: z
    .object({
      id: z.string(),
      kind: z.enum(["chapter", "character", "world", "outline", "note"]),
      title: z.string(),
      updated_at: z.string(),
    })
    .nullable(),
  session: z.object({ id: z.string(), title: z.string() }).nullable(),
  pending: z.number(),
});
import { documents } from "../../lib/documentKinds";

export function BookShowcase({
  menu,
  launch,
  ...context
}: ShowcaseContext & { menu: ReactNode; launch: (target: Destination) => void }) {
  const [activity, setActivity] = useState<z.infer<typeof activitySchema>>();
  useEffect(() => {
    const controller = new AbortController();
    void request("/books/" + context.book.id + "/activity", activitySchema, {
      signal: controller.signal,
    })
      .then(setActivity)
      .catch(() => {
        /* The book itself remains available if its shortcuts cannot load. */
      });
    return () => controller.abort();
  }, [context.book.id, context.book.updatedAt]);
  const doc = activity?.document,
    session = activity?.session,
    pending = activity?.pending ?? 0;
  return (
    <ShowcaseContent
      {...context}
      book={{ ...context.book, updatedAt: doc?.updated_at }}
      menu={menu}
      recentActions={
        doc || session || pending > 0 ? (
          <>
            {doc && (
              <button
                type="button"
                onClick={() =>
                  launch({
                    route: documents[doc.kind].route,
                    document: { id: doc.id, kind: doc.kind === "chapter" ? "chapter" : "entry" },
                  })
                }
              >
                <BookOpen size={17} />
                <span>
                  {documents[doc.kind].label} · {doc.title || "未命名"}
                </span>
              </button>
            )}
            {session && (
              <button
                type="button"
                onClick={() => launch({ route: "discussion", sessionId: session.id })}
              >
                <MessageCircle size={17} />
                <span>{session.title || "新对话"}</span>
              </button>
            )}
            {pending > 0 && (
              <button type="button" onClick={() => launch({ route: "pending" })}>
                <FileCheck2 size={17} />
                <span>审阅 · {pending} 条建议</span>
              </button>
            )}
          </>
        ) : null
      }
    />
  );
}
