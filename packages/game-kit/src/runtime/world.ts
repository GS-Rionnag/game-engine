// The world SDK (plan item 32): `ce.world.*` over the generated `WORLD`. Slugs are typed by `keyof WORLD.entities`, so
// an unknown slug is a tsc error; at run time an unknown slug throws too. A name drawn through the SDK is canon by
// construction: it is the dataset's spelling. Everything returned is frozen.
// Runs inside the game sandbox: no imports beyond the generated data, no Node APIs.
import { WORLD, type WorldData, type WorldEntity } from "./world-data";

const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

export interface WorldEntityView<Slug extends string = string> extends WorldEntity {
  readonly slug: Slug;
}

export interface WorldApi<Slug extends string> {
  /** Every slug, in the module's order. */
  slugs(): readonly Slug[];
  has(slug: string): slug is Slug;
  entity(slug: Slug): WorldEntityView<Slug>;
  /** The canon display name. */
  name(slug: Slug): string;
  /** Slugs this entity points at through relations of `type` (directed `from → to`), in the module's order. */
  related(slug: Slug, type: string): readonly Slug[];
  /** Slugs pointing at this entity through relations of `type` (`to ← from`). */
  relatedFrom(slug: Slug, type: string): readonly Slug[];
}

export type SlugOf<D extends WorldData> = keyof D["entities"] & string;

/** A world API over `data`; validates it once (slugs, relation ends) and throws on a malformed module. */
export function createWorld<D extends WorldData>(data: D): WorldApi<SlugOf<D>> {
  type Slug = SlugOf<D>;
  const views = new Map<string, WorldEntityView<Slug>>();
  for (const slug of Object.keys(data.entities)) {
    if (!SLUG.test(slug)) throw new Error(`world-data: bad slug "${slug}"`);
    const e = data.entities[slug] as WorldEntity;
    if (typeof e.name !== "string" || e.name.length === 0)
      throw new Error(`world-data: "${slug}" has no name`);
    views.set(
      slug,
      Object.freeze({ slug: slug as Slug, type: e.type, name: e.name, summary: e.summary }),
    );
  }
  const forward = new Map<string, Slug[]>();
  const backward = new Map<string, Slug[]>();
  const add = (m: Map<string, Slug[]>, key: string, value: Slug): void => {
    const list = m.get(key) ?? [];
    if (!list.includes(value)) list.push(value);
    m.set(key, list);
  };
  for (const r of data.relations) {
    if (!views.has(r.from) || !views.has(r.to)) {
      throw new Error(
        `world-data: relation ${r.from} -${r.type}-> ${r.to} names an unlisted entity`,
      );
    }
    add(forward, `${r.from}\u0000${r.type}`, r.to as Slug);
    add(backward, `${r.to}\u0000${r.type}`, r.from as Slug);
  }
  for (const m of [forward, backward]) for (const [k, v] of m) m.set(k, Object.freeze(v) as Slug[]);

  const slugs = Object.freeze([...views.keys()] as Slug[]);
  const get = (slug: string): WorldEntityView<Slug> => {
    const v = views.get(slug);
    if (v === undefined)
      throw new RangeError(`"${slug}" is not in this game's world (src/ce/world-data.ts)`);
    return v;
  };
  const NONE: readonly Slug[] = Object.freeze([]);

  return Object.freeze({
    slugs: () => slugs,
    has: (slug: string): slug is Slug => views.has(slug),
    entity: get,
    name: (slug: Slug) => get(slug).name,
    related: (slug: Slug, type: string) => {
      get(slug);
      return forward.get(`${slug}\u0000${type}`) ?? NONE;
    },
    relatedFrom: (slug: Slug, type: string) => {
      get(slug);
      return backward.get(`${slug}\u0000${type}`) ?? NONE;
    },
  });
}

export type WorldSlug = SlugOf<typeof WORLD>;

/** `ce.world`: the game's generated world. */
export const world: WorldApi<WorldSlug> = createWorld(WORLD);
