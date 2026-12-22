import { useCallback, useState } from "react";

// A request can finish after its dialog, document or conversation has changed.
export function useScopedError(scope: string | object | null) {
  const [state, setState] = useState({ scope, message: "" });
  if (state.scope !== scope) setState({ scope, message: "" });
  const report = useCallback(
    (message: string) => {
      setState((previous) => (previous.scope === scope ? { scope, message } : previous));
    },
    [scope],
  );
  return [state.message, report] as const;
}
