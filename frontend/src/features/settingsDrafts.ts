import { useCallback, useEffect, useState, type SetStateAction } from "react";
import { z } from "zod";

export function useSettingsDraft<T>(key: string, schema: z.ZodType<T>, empty: T) {
  const [draft, setDraft] = useState(() => {
    try {
      const raw = localStorage.getItem(key);
      if (raw !== null) {
        const result = schema.safeParse(JSON.parse(raw));
        if (result.success) return result.data;
      }
    } catch {
      // Storage may be disabled or a previous browser session may have left invalid data.
    }
    return empty;
  });
  const [storageFailed, setStorageFailed] = useState(false);

  const update = useCallback((next: SetStateAction<T>) => setDraft(next), []);
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(draft));
      setStorageFailed(false);
    } catch {
      setStorageFailed(true);
    }
  }, [draft, key]);

  return [draft, update, storageFailed] as const;
}

export function useSettingsUnloadWarning(atRisk: boolean) {
  useEffect(() => {
    if (!atRisk) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [atRisk]);
}
