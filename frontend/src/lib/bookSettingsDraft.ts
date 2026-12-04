import { z } from "zod";

const storedDraftSchema = z.object({
  title: z.string().optional(),
  rules: z.string().optional(),
  removeCover: z.boolean().optional(),
});

export type BookSettingsDraft = {
  title?: string;
  rules?: string;
  cover?: File | null;
};

export function createBookSettingsDraftStore() {
  // Keep replacement files and text that could not be persisted for this app session.
  const inMemory = new Map<string, { draft: BookSettingsDraft; atRisk: boolean }>();
  const storageKey = (key: string) => `inkwell:book-settings:draft:${key}`;

  return {
    read(key: string): BookSettingsDraft {
      const current = inMemory.get(key);
      if (current) return current.draft;
      try {
        const raw = localStorage.getItem(storageKey(key));
        if (!raw) return {};
        const draft = storedDraftSchema.parse(JSON.parse(raw));
        return {
          title: draft.title,
          rules: draft.rules,
          cover: draft.removeCover ? null : undefined,
        };
      } catch {
        return {};
      }
    },
    write(key: string, draft: BookSettingsDraft) {
      const { title, rules, cover } = draft;
      const storeText = title !== undefined || rules !== undefined || cover === null;
      try {
        if (storeText) {
          localStorage.setItem(
            storageKey(key),
            JSON.stringify({ title, rules, removeCover: cover === null }),
          );
        } else {
          localStorage.removeItem(storageKey(key));
        }
      } catch {
        inMemory.set(key, { draft, atRisk: storeText || Boolean(cover) });
        return;
      }
      if (cover) {
        inMemory.set(key, { draft, atRisk: true });
      } else {
        inMemory.delete(key);
      }
    },
    hasVolatileDrafts() {
      return Array.from(inMemory.values()).some(({ atRisk }) => atRisk);
    },
  };
}

export type BookSettingsDraftStore = ReturnType<typeof createBookSettingsDraftStore>;
