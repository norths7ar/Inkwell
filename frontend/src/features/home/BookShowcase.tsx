import { useEffect, useState } from "react";
import { z } from "zod";
import { request } from "../../lib/api";
import { loadWorkspaceSession } from "../../lib/workspaceSession";
import { ShowcaseContent } from "./ShowcaseContent";
import type { ShowcaseContext } from "./types";

const resumeSchema = z.object({ title: z.string(), updated_at: z.string() });

export function BookShowcase(context: ShowcaseContext) {
  const [resume, setResume] = useState<z.infer<typeof resumeSchema> | null>(null);
  useEffect(() => {
    const selected = loadWorkspaceSession(context.book.id)?.selected;
    if (!selected) return;
    const controller = new AbortController();
    const resource = selected.kind === "chapter" ? "chapters" : "entries";
    void request(`/${resource}/${selected.id}`, resumeSchema, { signal: controller.signal })
      .then(setResume)
      .catch(() => {
        // A deleted or unavailable recent document does not block opening the book.
      });
    return () => controller.abort();
  }, [context.book.id]);
  return (
    <ShowcaseContent
      {...context}
      book={{
        ...context.book,
        resumeTitle: resume?.title,
        updatedAt: resume?.updated_at,
      }}
    />
  );
}
