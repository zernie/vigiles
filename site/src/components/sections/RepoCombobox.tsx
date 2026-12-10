import { useEffect, useRef, useState } from "react";
import { CornerDownLeft, Star } from "lucide-react";
import { normalizeSlug } from "@/lib/deeplink";
import { useDebouncedValue, useClickOutside } from "@/lib/hooks";
import {
  fetchOwnerRepos,
  searchReposByName,
  rankRepos,
  formatStars,
  type RepoHit,
  type SearchFn,
  type SearchOutcome,
} from "@/demo/searchRepos";
import { cn } from "@/lib/utils";

/**
 * The typed-repo input, upgraded to an AUTOCOMPLETE combobox. Two modes, because most
 * people remember the REPO name, not the org:
 *   • no slash yet ("superpowers") → search repos by name across all of GitHub, so a
 *     bare name finds `obra/superpowers` without knowing the owner;
 *   • a slash ("obra/super") → scope to that owner's repos and filter client-side.
 * Either way, `owner/repo` + Enter still grades directly — autocomplete is an
 * ENHANCEMENT over the plain path, so any lookup failure (rate-limit, offline) just
 * shows no suggestions and never blocks the submit. Both GitHub lookups are injected
 * so a test / the api.github.com-blocked sandbox drives them with mock data.
 */

/** Split the typed text into `{ owner, fragment }` — everything before the first `/`
 *  is the owner; the rest is the repo fragment we filter the owner's repos against. */
function splitOwnerFragment(text: string): { owner: string; fragment: string } {
  const trimmed = text.trim();
  const i = trimmed.indexOf("/");
  if (i < 0) return { owner: trimmed, fragment: "" };
  return { owner: trimmed.slice(0, i), fragment: trimmed.slice(i + 1) };
}

/** A lookup we cache: a stable owner result (ok / not-found). Rate-limit + error stay
 *  retryable, mirroring the audit fetch's isCacheable. */
function isCacheable(o: SearchOutcome): boolean {
  return o.kind === "ok" || o.kind === "not-found";
}

export function RepoCombobox({
  onSubmit,
  searchOwner = fetchOwnerRepos,
  searchByName = searchReposByName,
  autoFocus = false,
}: {
  onSubmit: (slug: string) => void;
  /** Focus the input on mount: it was just revealed by the visitor's own click. */
  autoFocus?: boolean;
  /** Owner-scoped lookup (used once a `/` is typed). Injectable for tests. */
  searchOwner?: SearchFn;
  /** Global by-name search (used before a `/` is typed). Injectable for tests. */
  searchByName?: SearchFn;
}) {
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [invalid, setInvalid] = useState(false);
  // null = idle, "loading" = owner lookup in flight, else the settled outcome.
  const [outcome, setOutcome] = useState<SearchOutcome | "loading" | null>(
    null,
  );

  const rootRef = useRef<HTMLDivElement>(null);
  const cache = useRef(new Map<string, SearchOutcome>());
  const reqId = useRef(0);
  const abort = useRef<AbortController | null>(null);

  // Live split — used by the render (instant fragment filtering) + submit.
  const { owner: liveOwner, fragment } = splitOwnerFragment(text);
  // The FETCH target (mode + key) is derived from ONE debounced text, so mode and key
  // can never desync across the "/" boundary — a live mode paired with a stale
  // debounced key would fire a wrong-owner lookup (owner mode with the previous
  // bare-name key). A slash → scope to that owner; otherwise → a global name query.
  const debouncedText = useDebouncedValue(text, 300);
  const fetchHasSlash = debouncedText.includes("/");
  const fetchOwner = splitOwnerFragment(debouncedText).owner;
  const fetchMode: "owner" | "query" = fetchHasSlash ? "owner" : "query";
  const fetchKey = fetchHasSlash ? fetchOwner : debouncedText.trim();

  // Fetch suggestions for the debounced target (cached per mode+key so re-typing and
  // client-side fragment filtering never re-hit the network). Owner mode fetches an
  // owner's repos once; query mode searches by name across GitHub.
  useEffect(() => {
    // Invalidate any in-flight lookup UP FRONT: a newer target must supersede a prior
    // request even when this run resolves from cache or is too short to search —
    // otherwise a late resolution still matches the current id and overwrites the
    // suggestions with the prior query's results.
    const id = ++reqId.current;
    abort.current?.abort();
    const minLen = fetchMode === "query" ? 2 : 1;
    if (fetchKey.length < minLen) {
      setOutcome(null);
      return;
    }
    const cacheKey = `${fetchMode}:${fetchKey}`;
    const cached = cache.current.get(cacheKey);
    if (cached) {
      setOutcome(cached);
      return;
    }
    const ctrl = new AbortController();
    abort.current = ctrl;
    setOutcome("loading");
    const fetcher = fetchMode === "owner" ? searchOwner : searchByName;
    void fetcher(fetchKey, ctrl.signal).then((o) => {
      if (reqId.current !== id) return; // a newer target superseded us
      if (isCacheable(o)) cache.current.set(cacheKey, o);
      setOutcome(o);
    });
  }, [fetchMode, fetchKey, searchOwner, searchByName]);

  useClickOutside(rootRef, () => setOpen(false), open);

  // Owner mode filters the owner's repos by the typed fragment; query mode's results
  // arrive already ranked by stars from the search API, so show them as-is. Keyed on
  // fetchMode (matches the outcome), with the LIVE fragment for instant filtering.
  // STALE GUARD (both modes): the outcome was fetched for `fetchKey`, which lags the
  // live input by the 300ms debounce. Suppress ALL hits while the live key no longer
  // matches — the live owner (owner mode) or the live bare query (query mode) — so a
  // row from the PREVIOUS query can't stay clickable under the new input and submit
  // the wrong repo. The fragment isn't part of the key, so instant owner-fragment
  // filtering still works; the new results appear once the debounce catches up.
  const stale =
    fetchMode === "owner" ? liveOwner !== fetchOwner : text.trim() !== fetchKey;
  const hits: readonly RepoHit[] =
    !stale && outcome !== null && outcome !== "loading" && outcome.kind === "ok"
      ? fetchMode === "owner"
        ? rankRepos(outcome.repos, fragment)
        : outcome.repos.slice(0, 7)
      : [];

  // Keep the active row in range as the hit list changes under the cursor.
  useEffect(() => setActive(-1), [text]);

  const submit = (slugRaw?: string): void => {
    const slug = normalizeSlug(slugRaw ?? text);
    if (slug === null) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setOpen(false);
    onSubmit(slug);
  };
  const pick = (hit: RepoHit): void => {
    setText(hit.fullName);
    submit(hit.fullName);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) setOpen(true);
      if (hits.length > 0) setActive((a) => Math.min(a + 1, hits.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, -1));
    } else if (e.key === "Enter") {
      if (open && active >= 0 && hits[active]) pick(hits[active]);
      else submit();
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  };

  const hasText = text.trim().length > 0;
  const loading = outcome === "loading";
  const rateLimited =
    outcome !== null && outcome !== "loading" && outcome.kind === "rate-limit";
  // Show the panel only when there's something to say — suggestions, a live search,
  // or the one actionable note (rate limit → use the direct path).
  const showPanel =
    open && hasText && (hits.length > 0 || loading || rateLimited);

  return (
    <div ref={rootRef} className="relative mx-auto mt-8 w-full max-w-[28rem]">
      <div className="flex items-center gap-2 rounded-xl border border-border bg-background px-4 py-3 font-mono text-base focus-within:border-accent/60">
        <span className="shrink-0 select-none text-muted-foreground">
          $ testbud audit
        </span>
        <input
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setOpen(true);
            if (invalid) setInvalid(false);
          }}
          onFocus={() => {
            if (hasText) setOpen(true);
          }}
          onKeyDown={onKeyDown}
          autoFocus={autoFocus}
          placeholder="a repo name, or org/repo"
          aria-label="GitHub repo to grade (repo name, owner/repo, or URL)"
          aria-expanded={showPanel}
          aria-autocomplete="list"
          role="combobox"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          // 16px min (text-base) so iOS doesn't zoom the viewport on focus.
          className="min-w-0 flex-1 bg-transparent text-base text-foreground outline-none placeholder:text-muted-foreground/60"
        />
        {hasText && (
          <button
            type="button"
            onClick={() => submit()}
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:text-accent"
          >
            <CornerDownLeft className="h-3.5 w-3.5" aria-hidden /> Grade
          </button>
        )}
      </div>

      {showPanel && (
        <div
          role="listbox"
          className="absolute z-20 mt-2 max-h-80 w-full overflow-auto rounded-xl border border-border bg-background py-1 shadow-2xl"
        >
          {loading && (
            <div className="px-4 py-2.5 font-mono text-sm text-muted-foreground">
              {fetchMode === "owner" ? (
                <>
                  searching{" "}
                  <span className="text-foreground">@{fetchOwner}</span>…
                </>
              ) : (
                "searching repos…"
              )}
            </div>
          )}
          {rateLimited && (
            <div className="px-4 py-2.5 text-sm text-muted-foreground">
              GitHub&apos;s anonymous rate limit is hit — type the full{" "}
              <span className="font-mono text-foreground">owner/repo</span> and
              press Enter to grade it directly.
            </div>
          )}
          {hits.map((hit, i) => (
            <button
              key={hit.fullName}
              type="button"
              role="option"
              aria-selected={i === active}
              onMouseEnter={() => setActive(i)}
              onClick={() => pick(hit)}
              className={cn(
                "flex w-full items-center gap-3 px-4 py-2 text-left transition-colors",
                i === active ? "bg-accent/10" : "hover:bg-card",
              )}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate font-mono text-sm text-foreground">
                  {/* Query mode spans owners, so show owner/name; owner mode already
                      knows the owner, so the bare repo name is enough. */}
                  {fetchMode === "query" ? hit.fullName : hit.name}
                  {hit.archived && (
                    <span className="ml-2 text-xs text-muted-foreground">
                      archived
                    </span>
                  )}
                </span>
                {hit.description && (
                  <span className="block truncate text-xs text-muted-foreground">
                    {hit.description}
                  </span>
                )}
              </span>
              <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                <Star className="h-3 w-3" aria-hidden />
                {formatStars(hit.stars)}
              </span>
            </button>
          ))}
        </div>
      )}

      <p className="mt-2 text-center text-xs text-muted-foreground">
        {invalid ? (
          <span>
            Use <span className="font-mono text-foreground">owner/repo</span> or
            paste a GitHub URL.
          </span>
        ) : (
          // Honest disclosure: autocomplete + grading both query GitHub's API
          // directly from the browser (so what you type reaches GitHub), and the
          // trust pillar is that NO testbud server is ever involved. Don't claim
          // "nothing leaves the browser" — the GitHub calls do.
          "Public repos, via the GitHub API — no testbud server, nothing uploaded."
        )}
      </p>
    </div>
  );
}
