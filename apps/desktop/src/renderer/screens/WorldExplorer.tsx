import type { FactId, GetWorldResponse, SourceRef } from "@ce/contracts";
import { type ReactNode, useEffect, useMemo, useState } from "react";

type Tab = "characters" | "places" | "objects" | "events" | "rules";
const TABS: { id: Tab; label: string }[] = [
  { id: "characters", label: "Characters" },
  { id: "places", label: "Places" },
  { id: "objects", label: "Objects" },
  { id: "events", label: "Events" },
  { id: "rules", label: "Rules" },
];
const PREFIX_TAB: Record<string, Tab> = {
  char: "characters",
  place: "places",
  obj: "objects",
  event: "events",
  rule: "rules",
};

type Pack = GetWorldResponse["pack"];
type Entity =
  | Pack["characters"][number]
  | Pack["places"][number]
  | Pack["objects"][number]
  | Pack["events"][number]
  | Pack["rules"][number];

function label(e: Entity): string {
  if ("name" in e) return e.name;
  if ("summary" in e) return e.summary;
  return e.statement;
}

type Nav = (id: FactId) => void;
type Names = Map<string, string>;

function Ref({ id, names, onNavigate }: { id: FactId; names: Names; onNavigate: Nav }) {
  const name = names.get(id);
  if (name === undefined) return <span className="text-faint">{id}</span>;
  return (
    <button
      type="button"
      data-testid={`ref-${id}`}
      onClick={() => onNavigate(id)}
      className="rounded-sm border border-line-soft bg-surface px-1.5 py-0.5 text-ui-sm text-text transition-colors duration-120 ease-out-strong hover:border-accent hover:text-accent"
    >
      {name}
    </button>
  );
}

function Refs({ ids, names, onNavigate }: { ids: FactId[]; names: Names; onNavigate: Nav }) {
  if (ids.length === 0) return <span className="text-faint">None</span>;
  return (
    <span className="flex flex-wrap gap-1.5">
      {ids.map((id) => (
        <Ref key={id} id={id} names={names} onNavigate={onNavigate} />
      ))}
    </span>
  );
}

function Field({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[8rem_1fr] gap-3 py-2.5 font-text text-read">
      <dt className="text-ui-sm text-muted">{name}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

function Text({ value }: { value: string }) {
  return value || <span className="text-faint">None</span>;
}

function List({ items }: { items: string[] }) {
  if (items.length === 0) return <span className="text-faint">None</span>;
  return (
    <ul className="list-disc space-y-0.5 pl-4">
      {items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
  );
}

function Sources({ sources, chapters }: { sources: SourceRef[]; chapters: Map<number, string> }) {
  return (
    <section className="mt-5 space-y-2" data-testid="sources">
      <h3 className="m-0 text-ui font-semibold text-text">Sources</h3>
      {sources.map((s) => (
        <figure
          key={`${s.chapter}-${s.start}`}
          data-testid="source-card"
          className="m-0 rounded-md border border-line-soft bg-surface p-3.5 shadow-1"
        >
          <figcaption className="flex items-center gap-2 text-ui-sm font-medium text-muted">
            <span className="grid size-[18px] place-items-center rounded-full bg-thread-wash text-micro font-semibold text-thread">
              {s.chapter}
            </span>
            Chapter {s.chapter} — {chapters.get(s.chapter) ?? "Unknown chapter"}
          </figcaption>
          <blockquote className="m-0 mt-2 border-l-2 border-thread pl-3 font-text text-read italic text-text">
            {s.quote}
          </blockquote>
        </figure>
      ))}
    </section>
  );
}

function Fields({ entity, names, onNavigate }: { entity: Entity; names: Names; onNavigate: Nav }) {
  const refs = (ids: FactId[]) => <Refs ids={ids} names={names} onNavigate={onNavigate} />;
  if ("speech" in entity) {
    return (
      <>
        <Field name="Aliases">
          <List items={entity.aliases} />
        </Field>
        <Field name="Description">
          <Text value={entity.description} />
        </Field>
        <Field name="Appearance">
          <Text value={entity.appearance} />
        </Field>
        <Field name="Personality">
          <List items={entity.personality} />
        </Field>
        <Field name="Diction">
          <Text value={entity.speech.diction} />
        </Field>
        <Field name="Catchphrases">
          <List items={entity.speech.catchphrases} />
        </Field>
        <Field name="Sample lines">
          <List items={entity.speech.sampleLines} />
        </Field>
        <Field name="Abilities">
          <List items={entity.abilities} />
        </Field>
        <Field name="Relationships">
          {entity.relationships.length === 0 ? (
            <span className="text-faint">None</span>
          ) : (
            <ul className="space-y-0.5">
              {entity.relationships.map((r) => (
                <li key={`${r.to}-${r.kind}`}>
                  <Ref id={r.to} names={names} onNavigate={onNavigate} />
                  <span className="text-muted"> — {r.kind}</span>
                </li>
              ))}
            </ul>
          )}
        </Field>
        <Field name="Usual places">{refs(entity.usualPlaces)}</Field>
      </>
    );
  }
  if ("atmosphere" in entity) {
    return (
      <>
        <Field name="Description">
          <Text value={entity.description} />
        </Field>
        <Field name="Atmosphere">
          <Text value={entity.atmosphere} />
        </Field>
        <Field name="Connections">{refs(entity.connections)}</Field>
        <Field name="Inhabitants">{refs(entity.inhabitants)}</Field>
      </>
    );
  }
  if ("foundIn" in entity) {
    return (
      <>
        <Field name="Description">
          <Text value={entity.description} />
        </Field>
        <Field name="Properties">
          <List items={entity.properties} />
        </Field>
        <Field name="Found in">{refs(entity.foundIn)}</Field>
      </>
    );
  }
  if ("participants" in entity) {
    return (
      <>
        <Field name="Summary">
          <Text value={entity.summary} />
        </Field>
        <Field name="Order">{entity.order}</Field>
        <Field name="Place">{entity.place ? refs([entity.place]) : <Text value="" />}</Field>
        <Field name="Participants">{refs(entity.participants)}</Field>
      </>
    );
  }
  return (
    <>
      <Field name="Statement">
        <Text value={entity.statement} />
      </Field>
      <Field name="Kind">{entity.kind}</Field>
      <Field name="Applies to">{refs(entity.appliesTo)}</Field>
    </>
  );
}

function Skeleton() {
  return (
    <div data-testid="world-loading" className="animate-pulse space-y-3 p-6" aria-busy="true">
      <div className="h-6 w-48 rounded bg-board-well" />
      <div className="h-64 rounded bg-board" />
    </div>
  );
}

export function WorldExplorer() {
  const [world, setWorld] = useState<GetWorldResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("characters");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    window.ce

      .then((w) => {
        if (!cancelled) setWorld(w);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const names = useMemo(() => {
    const map: Names = new Map();
    if (world) {
      for (const t of TABS) for (const e of world.pack[t.id]) map.set(e.id, label(e));
    }
    return map;
  }, [world]);
  const chapters = useMemo(
    () => new Map((world?.chapters ?? []).map((c) => [c.chapter, c.title])),
    [world],
  );

  if (error) {
    return (
      <p role="alert" className="p-6 font-text text-read text-danger">
        Could not load the world: {error}
      </p>
    );
  }
  if (!world) return <Skeleton />;

  const all: Entity[] = world.pack[tab];
  const needle = query.trim().toLowerCase();
  const shown = needle
    ? all.filter((e) => {
        const aliases = "aliases" in e ? e.aliases.join(" ") : "";
        return `${label(e)} ${aliases}`.toLowerCase().includes(needle);
      })
    : all;
  const selected = all.find((e) => e.id === selectedId) ?? null;

  function navigate(id: FactId) {
    const target = PREFIX_TAB[id.split(".")[0] ?? ""];
    if (!target) return;
    setTab(target);
    setQuery("");
    setSelectedId(id);
  }

  return (
    <main data-testid="world-explorer" className="mx-auto w-full max-w-6xl space-y-5 px-6 py-8">
      <header>
        <h1 className="m-0 font-text text-display text-text">{world.pack.meta.title}</h1>
        <p className="mt-1 max-w-3xl font-text text-read text-muted">{world.pack.meta.summary}</p>
      </header>
      <div role="tablist" className="flex gap-1 border-b border-line-soft">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            data-testid={`world-tab-${t.id}`}
            onClick={() => {
              setTab(t.id);
              setQuery("");
              setSelectedId(null);
            }}
            className={`-mb-px border-b-2 px-3 py-2 text-ui font-medium transition-colors duration-120 ease-out-strong ${
              tab === t.id
                ? "border-thread text-text"
                : "border-transparent text-muted hover:text-text"
            }`}
          >
            {t.label}{" "}
            <span className="text-ui-sm tabular-nums text-muted">{world.pack[t.id].length}</span>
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
            className="w-full rounded-md border border-line bg-surface-raised px-2.5 py-1.5 text-ui text-text shadow-1 placeholder:text-faint hover:border-faint"
          />
          <ul data-testid="world-list" className="m-0 max-h-[60vh] list-none overflow-y-auto p-0">
            {shown.map((e) => (
              <li key={e.id}>
                <button
                  type="button"
                  data-testid={`entity-${e.id}`}
                  aria-current={e.id === selectedId ? "true" : undefined}
                  onClick={() => setSelectedId(e.id)}
                  className={`w-full truncate rounded-sm px-2.5 py-1.5 text-left text-ui transition-colors duration-120 ease-out-strong ${
                    e.id === selectedId
                      ? "bg-accent-wash font-medium text-accent"
                      : "text-text hover:bg-board-well"
                  }`}
                >
                  {label(e)}
                </button>
              </li>
            ))}
            {shown.length === 0 && <li className="px-2.5 py-1.5 text-ui text-faint">No matches</li>}
          </ul>
        </div>
        <div className="min-w-0">
          {selected ? (
            <article data-testid="entity-detail" data-entity-id={selected.id}>
              <h2 className="m-0 font-text text-heading text-text">{label(selected)}</h2>
              <p className="m-0 text-ui-sm text-faint">{selected.id}</p>
              <dl className="mt-3 divide-y divide-line-soft">
                <Fields entity={selected} names={names} onNavigate={navigate} />
              </dl>
              <Sources sources={selected.sources} chapters={chapters} />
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
