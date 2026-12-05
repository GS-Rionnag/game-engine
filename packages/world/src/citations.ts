import type { WorldIssue, WorldPack } from "@ce/contracts";

export function verifyCitations(pack: WorldPack, book: string): WorldIssue[] {
  const issues: WorldIssue[] = [];
  const facts = [
    ...pack.characters,
    ...pack.places,
    ...pack.objects,
    ...pack.events,
    ...pack.rules,
  ];
  for (const fact of facts) {
    for (const s of fact.sources) {
      if (s.start < 0 || s.end > book.length || s.start >= s.end) {
        issues.push({
          factId: fact.id,
          message: `source offsets ${s.start}-${s.end} out of range (book length ${book.length})`,
        });
      } else if (book.slice(s.start, s.end) !== s.quote) {
        issues.push({
          factId: fact.id,
          message: `quote does not match book at ${s.start}-${s.end}: "${s.quote.slice(0, 60)}"`,
        });
      }
    }
  }
  return issues;
}
