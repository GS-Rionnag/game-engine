# Quillbarrow: the bundled story world

An invented story world, written for this repository, so the app has a world to build games in. Every name, place and
event here is original.

*The Bottled Storm.* In a drought summer on a terraced hill town of orchards and beehives, the Cloudwrights' Guild's last
bottled storm vanishes from its vault the day before the Harvest Fair. The young beekeeper Tamsin Reed, helped by Pell, a
talking copper weather-vane, follows the trail to the Mayor's clerk, who sold the storm to a lowland mill baroness, and
brings the rain home.

## Files

| File | What it holds | Count |
|---|---|---|
| `data/world.json` | The world: tone, rules, story starters | 1 |
| `data/narrative.json` | The story arc, beat by beat | 1 |
| `data/factions.json` | Groups, like the Cloudwrights' Guild | 4 |
| `data/locations.json` | Large areas, like the Terraced Orchards | 3 |
| `data/landmarks.json` | Specific places, like the Weather Vault | 8 |
| `data/characters.json` | Everyone in the story | 12 |
| `data/objects.json` | Important items, like the Gale-Key | 10 |
| `data/events.json` | Key story moments | 12 |
| `data/relationships.json` | How everything connects (lives in, owns, member of, caused...) | 81 |
| `sources/book.txt` | The story itself, six short chapters (quote cards cite it) | 6 chapters |
| `sources/chapters.json` | Chapter offsets into `book.txt` | 6 |

The format is the lenient dataset schema in `packages/contracts/src/dataset.ts`, loaded by `packages/world`
(`loadDataset`). Every entity has a `slug` (`tamsin-reed-character`); each relationship links two slugs with a `type`
and a short `description`.

Licensed with the rest of the repository (MIT).
