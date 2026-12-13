import type { DatasetWorld } from "@ce/contracts";
import { useEffect, useMemo, useState } from "react";
import {
  buildExplorer,
  type DetailSection,
  detailSections,
  filterEntries,
  type RelationshipLine,
  relationshipLines,
  type TabId,
  worldHeader,
} from "./world-explorer-model";

const WORLD_ID = "quillbarrow";

function Skeleton() {
  return (
    <div data-testid="world-loading" className="animate-pulse space-y-3 p-6" aria-busy="true">
      <div className="h-6 w-48 rounded bg-board-well" />
      <div className="h-64 rounded bg-board" />
    </div>
  );
}

function Section({ section }: { section: DetailSection }) {
  return (
    <section
      data-testid={`detail-section-${section.key}`}
      className="mt-5 first:mt-3"
      aria-label={section.label}
    >
      <h3 className="m-0 text-ui font-semibold text-text">{section.label}</h3>
      <dl className="mt-1 divide-y divide-line-soft">
        {section.fields.map((f) => (
          <div key={f.key} className="grid grid-cols-[8rem_1fr] gap-3 py-2.5 font-text text-read">
            <dt className="text-ui-sm text-muted">{f.label}</dt>
            <dd className="m-0 min-w-0 break-words">
              {f.text !== null ? (
                f.text
              ) : (
                <ul className="m-0 list-disc space-y-0.5 pl-4">
                  {f.items.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Relationships({
  lines,
  onNavigate,
}: {
  lines: RelationshipLine[];
  onNavigate: (slug: string) => void;
}) {
  return (
    <section data-testid="detail-relationships" className="mt-5" aria-label="Relationships">
      <h3 className="m-0 text-ui font-semibold text-text">Relationships</h3>
      {lines.length === 0 ? (
        <p className="mt-1 font-text text-read text-muted">No relationships recorded.</p>
      ) : (
        <ul className="m-0 mt-2 list-none space-y-1.5 p-0">
          {lines.map((l) => {
            const body = (
              <>
                <span className="block text-ui text-text">{l.text}</span>
                {l.description && (
                  <span className="mt-0.5 block text-ui-sm text-muted">{l.description}</span>
                )}
              </>
            );
            const key = `${l.text}-${l.description ?? ""}`;
            return (
              <li key={key}>
                {l.otherSlug === null ? (
                  <div
                    data-testid="relationship-row"
                    className="rounded-md border border-line-soft bg-surface px-3 py-2"
                  >
                    {body}
                  </div>
                ) : (
                  <button
                    type="button"
                    data-testid="relationship-row"
                    data-target={l.otherSlug}
                    onClick={() => onNavigate(l.otherSlug as string)}
                    className="w-full rounded-md border border-line-soft bg-surface px-3 py-2 text-left transition-colors duration-120 ease-out-strong hover:border-accent"
                  >
                    {body}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function WorldExplorer() {
  const [world, setWorld] = useState<DatasetWorld | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<TabId>("characters");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    window.ce
      .getDataset(WORLD_ID)
      .then((r) => {
        if (!cancelled) setWorld(r.world);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const explorer = useMemo(() => (world ? buildExplorer(world) : null), [world]);
  const entry = selected && explorer ? (explorer.bySlug.get(selected) ?? null) : null;
  const sections = useMemo(() => (entry ? detailSections(entry.entity) : []), [entry]);
  const lines = useMemo(
    () => (world && explorer && entry ? relationshipLines(world, explorer, entry.slug) : []),
    [world, explorer, entry],
  );

  if (error) {
    return (
      <p role="alert" className="p-6 font-text text-read text-danger">
        Could not load the world: {error}
      </p>
    );
  }
  if (!world || !explorer) return <Skeleton />;
  if (explorer.tabs.length === 0) {
    return <p className="p-6 font-text text-read text-muted">This world has no entries yet.</p>;
  }

  const header = worldHeader(world);
  const current = explorer.tabs.find((t) => t.id === tab) ?? explorer.tabs[0];
  const shown = current ? filterEntries(current.entries, query) : [];

  function navigate(slug: string) {
    const target = explorer?.bySlug.get(slug);
    if (!target) return;
    setTab(target.tab);
    setQuery("");
    setSelected(slug);
  }

  return (
    <main data-testid="world-explorer" className="mx-auto w-full max-w-6xl space-y-5 px-6 py-8">
      <header>
        <h1 className="m-0 font-text text-display text-text">{header.title}</h1>
        {header.summary && (
          <p className="mt-1 max-w-3xl font-text text-read text-muted">{header.summary}</p>
        )}
      </header>
      <div role="tablist" className="flex gap-1 border-b border-line-soft">
        {explorer.tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={current?.id === t.id}
            data-testid={`world-tab-${t.id}`}
            onClick={() => {
              setTab(t.id);
              setQuery("");
              setSelected(null);
            }}
            className={`-mb-px border-b-2 px-3 py-2 text-ui font-medium transition-colors duration-120 ease-out-strong ${
              current?.id === t.id
                ? "border-thread text-text"
                : "border-transparent text-muted hover:text-text"
            }`}
          >
            {t.label} <span className="text-ui-sm tabular-nums text-muted">{t.entries.length}</span>
          </button>
        ))}
      </div>
      <div className="grid grid-cols-[18rem_1fr] gap-6">
        <div className="space-y-2">
          <input
            type="search"
            data-testid="world-search"
            aria-label="Search"
            placeholder="Search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full rounded-md border border-line bg-surface-raised px-2.5 py-1.5 text-ui text-text shadow-1 placeholder:text-muted hover:border-faint"
          />
          <ul data-testid="world-list" className="m-0 max-h-[60vh] list-none overflow-y-auto p-0">
            {shown.map((e) => (
              <li key={e.slug}>
                <button
                  type="button"
                  data-testid="world-entry"
                  data-slug={e.slug}
                  aria-current={e.slug === selected ? "true" : undefined}
                  onClick={() => setSelected(e.slug)}
                  className={`flex w-full items-baseline justify-between gap-2 rounded-sm px-2.5 py-1.5 text-left text-ui transition-colors duration-120 ease-out-strong ${
                    e.slug === selected
                      ? "bg-accent-wash font-medium text-accent"
                      : "text-text hover:bg-board-well"
                  }`}
                >
                  <span className="truncate">{e.name}</span>
                  {e.kind && <span className="shrink-0 text-ui-sm text-muted">{e.kind}</span>}
                </button>
              </li>
            ))}
            {shown.length === 0 && <li className="px-2.5 py-1.5 text-ui text-muted">No matches</li>}
          </ul>
        </div>
        <div className="min-w-0">
          {entry ? (
            <article data-testid="entity-detail" data-entity-id={entry.slug}>
              <h2 className="m-0 font-text text-heading text-text">{entry.name}</h2>
              {entry.kind && <p className="m-0 text-ui-sm text-muted">{entry.kind}</p>}
              {sections.map((s) => (
                <Section key={s.key} section={s} />
              ))}
              <Relationships lines={lines} onNavigate={navigate} />
            </article>
          ) : (
            <p className="font-text text-read text-muted">
              Select an entry to see everything the world says about it.
            </p>
          )}
        </div>
      </div>
    </main>
  );
}
