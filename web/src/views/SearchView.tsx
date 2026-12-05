import { useEffect, useRef, useState } from "react";
import type { Conversation } from "../../../shared/types.ts";
import { api, errorText } from "../lib/api.ts";
import { formatWhen } from "../lib/format.ts";
import { useApp } from "../context.ts";
import { ViewHeader } from "../components/ViewHeader.tsx";
import { InlineError } from "../components/common.tsx";
import { IconSearch } from "../components/icons.tsx";

type Hit = Conversation & { hit: string | null };

/** Show the part of the matching message around the first occurrence of the query. */
function excerpt(raw: string, query: string): { before: string; match: string; after: string } | null {
  // Hits are Markdown; drop the emphasis/heading/code marks so the excerpt reads as plain text.
  const text = raw.replace(/[*_`#>]+/g, "").replace(/\s+/g, " ");
  const index = text.toLowerCase().indexOf(query.toLowerCase());
  if (index < 0) return null;
  const start = Math.max(0, index - 50);
  const end = Math.min(text.length, index + query.length + 90);
  return {
    before: (start > 0 ? "…" : "") + text.slice(start, index).replace(/\s+/g, " "),
    match: text.slice(index, index + query.length),
    after: text.slice(index + query.length, end).replace(/\s+/g, " ") + (end < text.length ? "…" : ""),
  };
}

export function SearchView() {
  const { navigate } = useApp();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Hit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [searched, setSearched] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  useEffect(() => input.current?.focus(), []);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults(null);
      setSearched("");
      return;
    }
    const id = ++seq.current;
    const timer = window.setTimeout(async () => {
      try {
        const hits = await api<Hit[]>(`/api/search?q=${encodeURIComponent(q)}`);
        if (id !== seq.current) return;
        setResults(hits);
        setSearched(q);
        setError(null);
      } catch (err) {
        if (id === seq.current) setError(errorText(err));
      }
    }, 200);
    return () => window.clearTimeout(timer);
  }, [query]);

  return (
    <div className="view">
      <ViewHeader title="チャットを検索" />
      <div className="page">
        <div className="page-inner">
          <label className="search-box">
            <IconSearch />
            <span className="sr-only">検索する言葉</span>
            <input
              ref={input}
              type="search"
              className="search-input"
              placeholder="タイトルや本文の言葉で検索"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <InlineError message={error} />
          {results && (
            <p className="muted-small result-count" role="status">
              「{searched}」の検索結果：{results.length}件
            </p>
          )}
          {results && results.length === 0 && <p className="empty-text">見つかりませんでした。別の言葉で試してください。</p>}
          <ul className="result-list">
            {results?.map((result) => {
              const part = result.hit ? excerpt(result.hit, searched) : null;
              return (
                <li key={result.id}>
                  <button type="button" className="result-item" onClick={() => navigate({ view: "chat", id: result.id })}>
                    <span className="result-title">{result.title}</span>
                    {part ? (
                      <span className="result-snippet">
                        {part.before}
                        <mark>{part.match}</mark>
                        {part.after}
                      </span>
                    ) : (
                      <span className="result-snippet muted-small">タイトルに一致</span>
                    )}
                    <span className="muted-small">{formatWhen(result.updatedAt)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </div>
  );
}
