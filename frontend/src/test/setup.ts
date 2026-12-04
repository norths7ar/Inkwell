import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";

// jsdom has no layout engine; CodeMirror still measures DOM ranges during updates.
Object.defineProperty(Range.prototype, "getClientRects", { value: () => [] });
Object.defineProperty(Range.prototype, "getBoundingClientRect", { value: () => new DOMRect() });

const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");

function mockWebLocks() {
  const active = new Map<string, Set<{ mode: LockMode; released: Promise<void> }>>();
  return {
    async request<T>(name: string, options: LockOptions, callback: (lock: Lock | null) => T) {
      const mode = options.mode ?? "exclusive";
      const leases = active.get(name) ?? new Set();
      active.set(name, leases);
      for (;;) {
        options.signal?.throwIfAborted();
        const conflict = [...leases].find(
          (lease) => mode === "exclusive" || lease.mode === "exclusive",
        );
        if (!conflict) break;
        if (options.ifAvailable) return callback(null);
        await conflict.released;
      }
      let release = () => {};
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const lease = { mode, released };
      leases.add(lease);
      try {
        return await callback({ name, mode });
      } finally {
        leases.delete(lease);
        release();
      }
    },
  };
}

beforeEach(() => {
  Object.defineProperty(navigator, "locks", { configurable: true, value: mockWebLocks() });
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new Error("Unexpected HTTP request: mock fetch in this test"))),
  );
});

afterEach(() => {
  cleanup();
  if (originalLocks) Object.defineProperty(navigator, "locks", originalLocks);
  else Reflect.deleteProperty(navigator, "locks");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
