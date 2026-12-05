import type { WorldPack } from "@ce/contracts";

const GIST_WORDS = 15;

function gist(text: string): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const cut = words.slice(0, GIST_WORDS).join(" ");
  return words.length > GIST_WORDS ? `${cut}…` : cut;
}

function lines<T extends { id: string }>(items: T[], describe: (item: T) => string): string[] {
  return [...items]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((item) => `${item.id} — ${describe(item)}`);
}

export function worldSummary(pack: WorldPack): string {
  const out = [`# ${pack.meta.title}`, `Tone: ${pack.meta.tone.join(", ")}`];
  const section = (title: string, body: string[]) => {
    if (body.length > 0) out.push("", `## ${title}`, ...body);
  };
  section(
    "Characters",
    lines(pack.characters, (c) => `${c.name}: ${gist(c.description)}`),
  );
  section(
    "Places",
    lines(pack.places, (p) => `${p.name}: ${gist(p.description)}`),
  );
  section(
    "Objects",
    lines(pack.objects, (o) => `${o.name}: ${gist(o.description)}`),
  );
  section(
    "Rules",
    lines(pack.rules, (r) => `${r.kind}: ${gist(r.statement)}`),
  );
  return out.join("\n");
}
