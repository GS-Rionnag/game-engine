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
  if (name === undefined) return <span className="text-neutral-400">{id}</span>;
  return (
    <button
      type="button"
      data-testid={`ref-${id}`}
      onClick={() => onNavigate(id)}
      className="text-sky-800 underline decoration-sky-300 hover:decoration-sky-800"
    >
      {name}
    </button>
  );
}

function Refs({ ids, names, onNavigate }: { ids: FactId[]; names: Names; onNavigate: Nav }) {
  if (ids.length === 0) return <span className="text-neutral-400">None</span>;
  return (
    <span className="flex flex-wrap gap-x-3 gap-y-1">
      {ids.map((id) => (
        <Ref key={id} id={id} names={names} onNavigate={onNavigate} />
      ))}
    </span>
  );
}

function Field({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[8rem_1fr] gap-3 py-1.5 text-sm">
      <dt className="text-neutral-500">{name}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

function Text({ value }: { value: string }) {
  return value || <span className="text-neutral-400">None</span>;
}

function List({ items }: { items: string[] }) {
  if (items.length === 0) return <span className="text-neutral-400">None</span>;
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
      <h3 className="text-sm font-semibold">Sources</h3>
      {sources.map((s) => (
        <figure
          key={`${s.chapter}-${s.start}`}
          data-testid="source-card"
          className="rounded border border-neutral-200 bg-neutral-50 p-3"
        >
          <figcaption className="text-xs font-medium text-neutral-500">
            Chapter {s.chapter} — {chapters.get(s.chapter) ?? "Unknown chapter"}
          </figcaption>
          <blockquote className="mt-1 text-sm italic">{s.quote}</blockquote>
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
            <span className="text-neutral-400">None</span>
          ) : (
            <ul className="space-y-0.5">
              {entity.relationships.map((r) => (
                <li key={`${r.to}-${r.kind}`}>
                  <Ref id={r.to} names={names} onNavigate={onNavigate} />
                  <span className="text-neutral-500"> — {r.kind}</span>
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
      <div className="h-6 w-48 rounded bg-neutral-200" />
      <div className="h-64 rounded bg-neutral-100" />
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
      <p role="alert" className="p-6 text-sm text-red-700">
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
    <main data-testid="world-explorer" className="mx-auto max-w-6xl space-y-4 p-6">
      <header>
        <h1 className="text-xl font-semibold">{world.pack.meta.title}</h1>
        <p className="mt-1 max-w-3xl text-sm text-neutral-600">{world.pack.meta.summary}</p>
      </header>
      <div role="tablist" className="flex gap-1 border-b border-neutral-200">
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
            className={`px-3 py-1.5 text-sm ${
              tab === t.id
                ? "border-b-2 border-neutral-900 font-semibold"
                : "text-neutral-500 hover:text-neutral-900"
            }`}
          >
            {t.label} <span className="text-xs text-neutral-400">{world.pack[t.id].length}</span>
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
            className="w-full rounded border border-neutral-300 px-2 py-1.5 text-sm"
          />
          <ul data-testid="world-list" className="max-h-[60vh] overflow-y-auto">
            {shown.map((e) => (
              <li key={e.id}>
                <button
                  type="button"
                  data-testid={`entity-${e.id}`}
                  aria-current={e.id === selectedId ? "true" : undefined}
                  onClick={() => setSelectedId(e.id)}
                  className={`w-full truncate rounded px-2 py-1 text-left text-sm ${
                    e.id === selectedId ? "bg-neutral-900 text-white" : "hover:bg-neutral-100"
                  }`}
                >
                  {label(e)}
                </button>
              </li>
            ))}
            {shown.length === 0 && (
              <li className="px-2 py-1 text-sm text-neutral-400">No matches</li>
            )}
          </ul>
        </div>
        <div className="min-w-0">
          {selected ? (
            <article data-testid="entity-detail" data-entity-id={selected.id}>
              <h2 className="text-lg font-semibold">{label(selected)}</h2>
              <p className="text-xs text-neutral-400">{selected.id}</p>
              <dl className="mt-3 divide-y divide-neutral-100">
                <Fields entity={selected} names={names} onNavigate={navigate} />
              </dl>
              <Sources sources={selected.sources} chapters={chapters} />
            </article>
          ) : (
            <p className="text-sm text-neutral-400">
              Select an entry to see everything the world says about it.
            </p>
          )}
        </div>
      </div>
    </main>
  );
}
