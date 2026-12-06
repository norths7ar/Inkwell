import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Search } from "lucide-react";
import { Alert, Button } from "../../components/ui";
import { errorText, request } from "../../lib/api";
import { flushCreativeDocuments } from "../../lib/documentSaving";
import { searchPageSchema, type SearchHit } from "../../lib/schema";
import type { SearchNavigation } from "../../lib/searchNavigation";

export type SearchDestination = Omit<SearchNavigation, "requestId">;
type ResultAction = { hit: SearchHit; destination: SearchDestination; key: string };
const NO_RESULTS: SearchHit[] = [];

function Highlight({ text, ranges }: { text: string; ranges: { from: number; to: number }[] }) {
  const parts: ReactNode[] = [];
  let end = 0;
  for (const range of ranges) {
    parts.push(text.slice(end, range.from));
    parts.push(<mark key={range.from}>{text.slice(range.from, range.to)}</mark>);
    end = range.to;
  }
  parts.push(text.slice(end));
  return <>{parts}</>;
}

export function BookSearch({
  bookId,
  open,
  onOpenChange,
  describe,
  onNavigate,
}: {
  bookId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  describe: (hit: SearchHit) => { label: string; icon: ReactNode };
  onNavigate: (hit: SearchHit, destination: SearchDestination) => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const term = query.trim();
  const [results, setResults] = useState<{ term: string; items: SearchHit[]; next: number | null }>(
    {
      term: "",
      items: [],
      next: null,
    },
  );
  const [searching, setSearching] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  const [active, setActive] = useState(0);
  const [retry, setRetry] = useState(0);
  const generation = useRef(0);
  const navigation = useRef(false);
  const navigated = useRef(false);
  const completedSearch = useRef<{ term: string; retry: number } | null>(null);
  const activeButton = useRef<HTMLButtonElement>(null);
  const savedScroll = useRef(0);
  const keyboardMove = useRef(false);
  const items = term === results.term ? results.items : NO_RESULTS;
  const waiting = searching || (Boolean(term) && term !== results.term);
  const actions = useMemo(
    () =>
      items.flatMap((hit) => {
        const key = `${hit.target_type}:${hit.target_id}`;
        const rows: ResultAction[] = [];
        if (hit.title_matches.length)
          rows.push({ hit, destination: { field: "title", query: term }, key: `${key}:title` });
        hit.matches.forEach((occurrence) =>
          rows.push({
            hit,
            destination: { field: "body", query: term, occurrence },
            key: `${key}:${occurrence.from}`,
          }),
        );
        return rows;
      }),
    [items, term],
  );

  useEffect(() => {
    if (!open) return;
    if (completedSearch.current?.term === term && completedSearch.current.retry === retry) return;
    const version = ++generation.current;
    const abort = new AbortController();
    if (!term) return () => abort.abort();
    const timer = window.setTimeout(() => {
      setSearching(true);
      setError("");
      void flushCreativeDocuments(bookId)
        .then(() => {
          abort.signal.throwIfAborted();
          return request(
            `/books/${bookId}/search?q=${encodeURIComponent(term)}`,
            searchPageSchema,
            { signal: abort.signal },
          );
        })
        .then((page) => {
          if (abort.signal.aborted || generation.current !== version) return;
          completedSearch.current = { term, retry };
          setResults({ term, items: page.items, next: page.has_more ? page.next_offset : null });
          setActive((value) =>
            Math.min(
              value,
              Math.max(
                0,
                page.items.reduce(
                  (count, hit) =>
                    count + hit.matches.length + Number(Boolean(hit.title_matches.length)),
                  0,
                ) - 1,
              ),
            ),
          );
        })
        .catch((failure: unknown) => {
          if (!abort.signal.aborted && generation.current === version) setError(errorText(failure));
        })
        .finally(() => {
          if (!abort.signal.aborted && generation.current === version) setSearching(false);
        });
    }, 240);
    return () => {
      window.clearTimeout(timer);
      abort.abort();
      generation.current = version + 1;
    };
  }, [bookId, open, term, retry]);

  useEffect(() => {
    if (keyboardMove.current) {
      activeButton.current?.scrollIntoView({ block: "nearest" });
      keyboardMove.current = false;
    }
  }, [active]);

  async function loadMore() {
    if (loadingMore || results.next === null) return;
    const version = generation.current;
    setLoadingMore(true);
    setError("");
    try {
      const page = await request(
        `/books/${bookId}/search?q=${encodeURIComponent(term)}&offset=${results.next}`,
        searchPageSchema,
      );
      if (generation.current !== version) return;
      setResults((current) => {
        const known = new Set(current.items.map((hit) => `${hit.target_type}:${hit.target_id}`));
        return {
          term,
          items: [
            ...current.items,
            ...page.items.filter((hit) => !known.has(`${hit.target_type}:${hit.target_id}`)),
          ],
          next: page.has_more ? page.next_offset : null,
        };
      });
    } catch (failure) {
      if (generation.current === version) setError(errorText(failure));
    } finally {
      setLoadingMore(false);
    }
  }

  async function navigate(action: ResultAction | undefined) {
    if (!action || navigation.current || waiting) return;
    navigation.current = true;
    setOpening(true);
    setError("");
    try {
      await onNavigate(action.hit, action.destination);
      navigated.current = true;
      onOpenChange(false);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      navigation.current = false;
      setOpening(false);
    }
  }

  let actionIndex = 0;
  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (!navigation.current) onOpenChange(next);
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="dialog-overlay" />
        <DialogPrimitive.Content
          className="spotlight-dialog"
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            if (navigated.current) event.preventDefault();
            navigated.current = false;
          }}
        >
          <DialogPrimitive.Title className="sr-only">搜索全书</DialogPrimitive.Title>
          <div className="spotlight-bar">
            <Search size={18} />
            <input
              className="spotlight-input"
              autoFocus
              value={query}
              disabled={opening}
              onChange={(event) => {
                setQuery(event.target.value);
                if (event.target.value.trim() === term) return;
                setActive(0);
                setError("");
                setSearching(false);
                completedSearch.current = null;
                savedScroll.current = 0;
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || waiting || !actions.length) return;
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  keyboardMove.current = true;
                  setActive(
                    (current) =>
                      (current + (event.key === "ArrowDown" ? 1 : -1) + actions.length) %
                      actions.length,
                  );
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  const action = actions[active];
                  if (action) void navigate(action);
                }
              }}
              placeholder="搜索章节、角色、背景设定、提纲与笔记…"
              aria-label="搜索全书"
            />
            {items.length > 0 && (
              <Button
                variant="ghost"
                size="compact"
                disabled={waiting || opening || loadingMore}
                onClick={() => setRetry((value) => value + 1)}
              >
                刷新结果
              </Button>
            )}
            <kbd className="spotlight-kbd">Esc</kbd>
          </div>
          <div
            className="spotlight-results"
            ref={(element) => {
              if (element) element.scrollTop = savedScroll.current;
            }}
            onScroll={(event) => {
              savedScroll.current = event.currentTarget.scrollTop;
            }}
            aria-busy={waiting || opening}
          >
            <Alert>{error}</Alert>
            {error && (
              <Button variant="link" onClick={() => setRetry((value) => value + 1)}>
                重新搜索
              </Button>
            )}
            {!term ? (
              <p className="spotlight-hint">输入关键词检索全书 · ↑↓ 切换 · Enter 打开</p>
            ) : waiting && !error ? (
              <p className="spotlight-hint" role="status">
                正在搜索…
              </p>
            ) : !items.length && !error ? (
              <p className="spotlight-hint">没有找到相关内容</p>
            ) : (
              items.map((hit) => {
                const description = describe(hit);
                const titleAction = hit.title_matches.length ? actionIndex++ : -1;
                return (
                  <section className="spotlight-group" key={`${hit.target_type}:${hit.target_id}`}>
                    {titleAction >= 0 ? (
                      <button
                        type="button"
                        className={`spotlight-hit ${active === titleAction ? "is-active" : ""}`}
                        ref={active === titleAction ? activeButton : undefined}
                        disabled={opening || waiting}
                        onMouseEnter={() => setActive(titleAction)}
                        onClick={() => void navigate(actions[titleAction])}
                      >
                        {description.icon}
                        <span className="spotlight-hit-top">
                          <strong>
                            <Highlight text={hit.title} ranges={hit.title_matches} />
                          </strong>
                          <span className="spotlight-hit-kind">{description.label} · 标题</span>
                        </span>
                      </button>
                    ) : (
                      <div className="spotlight-group-heading">
                        {description.icon}
                        <strong>{hit.title}</strong>
                        <span className="spotlight-hit-kind">{description.label}</span>
                      </div>
                    )}
                    {hit.matches.map((occurrence) => {
                      const index = actionIndex++;
                      return (
                        <button
                          type="button"
                          key={occurrence.from}
                          className={`spotlight-hit ${active === index ? "is-active" : ""}`}
                          ref={active === index ? activeButton : undefined}
                          disabled={opening || waiting}
                          onMouseEnter={() => setActive(index)}
                          onClick={() => void navigate(actions[index])}
                        >
                          <span className="sr-only">{hit.title}，正文命中：</span>
                          <span className="spotlight-excerpt">
                            <Highlight
                              text={occurrence.excerpt}
                              ranges={[
                                { from: occurrence.excerpt_from, to: occurrence.excerpt_to },
                              ]}
                            />
                          </span>
                        </button>
                      );
                    })}
                  </section>
                );
              })
            )}
            {results.term === term && results.next !== null && !waiting && (
              <Button
                variant="ghost"
                disabled={loadingMore || opening}
                onClick={() => void loadMore()}
              >
                {loadingMore ? "正在加载…" : "加载更多结果"}
              </Button>
            )}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

import "./search.css";
