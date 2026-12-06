# M12 S6 — Free (CC0 / public-domain) sound sources and how the engine gets them

Status: desk research, complete. No keys, no sign-ups, no audio downloaded. Accessed 2026-12-06.
Question: which free, copyright-free sound-effect and music sources hold up, and what is the best way for the engine
(Node utility process; bots have no web access) to get sounds for the Sound bot when the user has approved it for a game.
Procedural sound (ZzFX/plinkfx) stays the always-on default; this only covers the optional "free sounds from the internet" path.

Legend: **[O]** read on an official page fetched 2026-12-06. **[S]** only in a search snippet or third-party page.
**[U]** unverified (page blocked, empty, or silent on the point).

## 1. Recommendation

- **Primary: (b) a curated CC0 catalogue, built by us once and downloaded once after the user agrees.** Start from
  Kenney's audio packs. Kenney states that all its assets are CC0 and attribution is not required [O,
  https://kenney.nl/support]; the author himself publishes them, which is the strongest licence certainty of any candidate.
  The app ships a small `catalogue.json` index (tags, category, duration, sha256, author, licence per file). On consent the
  engine downloads the pinned pack archives (URL + sha256, over HTTPS to an allow-listed host), verifies them, unpacks
  them to the app's data folder and from then on matches bot requests **offline** against the index. No key, no sign-up,
  no user data on the wire, same answer every time for the same request.
- **Mirror the pinned archives ourselves.** CC0 allows redistribution, and Kenney's direct zip URLs carry a hash and
  timestamp that change when a pack is re-uploaded [S, https://github.com/Mcamento8/open-game-sfx-index/blob/main/SOURCES.md].
  Host the vetted zips as release assets of our own repo (or bundle them) and keep the Kenney page as the
  provenance URL. Link rot then cannot break an approved game. Caveats (review, 2026-12-06): Kenney's support page says
  nothing specific about mirroring, so this rests on CC0 itself; strip logo, preview and badge images from mirrored
  zips and never use Kenney's name or logo as an endorsement. CC0 does not cover third-party rights (trademarks,
  recorded likenesses), which matters most for OpenGameArt uploads — curate those by hand.
- **Fallback: (a) Openverse API, `license=cc0` (plus `pdm`), anonymous, behind a second, explicit consent.** It is the
  only source found that offers a **server-side CC0 filter for audio with no key or account** [S, see §3.4], and it
  returns per-item `license`, `license_url`, `creator`, `foreign_landing_url`. It is a fallback because (i) Openverse
  says it does not verify licences [O], so the engine must re-check the upstream page, (ii) its anonymous limits are low
  (20/min, 200/day [S], from a GitHub issue, not an official page), (iii) searches send the query text off the machine,
  and (iv) its audio mostly points at Freesound previews and Wikimedia files whose own terms must still be met (§3.3,
  §3.5). **Requirement if built:** Openverse's terms require apps using the API to state they were made using Openverse
  and are not endorsed or certified by it [O] — put that line in the app's credits/about and in the export credits of
  any game that used the fallback.
- **Rejected as engine sources:** Freesound direct (needs an app key and per-user OAuth2 for originals), Pixabay, Mixkit,
  Zapsplat, Sonniss, BBC, Incompetech (none are CC0; several forbid redistributing the files, which exported games do);
  FreePD (closed). See §2.
- **Music is the weak spot.** The only verified CC0 music from the shortlisted sources is Kenney's *Music Jingles*
  (85 assets [O, https://kenney.nl/assets/music-jingles]). Full-length CC0 loops need per-asset curation from
  OpenGameArt (licence is per asset, §3.2); that is a maintainer task, not something to automate. Until then the Sound bot
  keeps generating music procedurally.
- **Open items for the owner:** (1) which extra packs to curate (OGA CC0 music, more SFX); (2) bundle in the installer vs
  download after consent (this doc assumes download, to honour the consent step); (3) whether Freesound-hosted files
  surfaced through Openverse are acceptable under Freesound's no-scraping terms (§3.3), otherwise limit the fallback to
  `source=wikimedia_audio`.

## 2. Source comparison

"CC0?" says whether the licence is genuinely CC0/public domain and at what granularity.

| Source | CC0? | API | Verdict |
|---|---|---|---|
| **Kenney** (kenney.nl) | **Yes, site-wide**, every asset; attribution not required [O, support page]. Pack pages say "CC0 License" [O] | None; zip download per pack | **Primary catalogue source** |
| **OpenGameArt** | **Per asset only.** Site mixes CC0, CC-BY, CC-BY-SA, GPL/LGPL, OGA-BY, WTFPL; "assume attribution" unless stated [S, FAQ via search] | None found [U]; fetch of the FAQ returned 403 [U] | **Curated, hand-checked CC0 packs only**; never crawl |
| **Freesound** | **Per file.** CC0, CC-BY, CC-BY-NC mixed; filter `license:"Creative Commons 0"` [O] | Yes, but app key needs a Freesound account; originals need OAuth2 end-user login [O] | **Reject as direct engine source** (§3.3) |
| **Openverse** | **Per item**, aggregator over Freesound, Wikimedia, Jamendo [S]; does not verify licences [O] | Yes, anonymous OK; `license=cc0` [S] | **Fallback** (§3.4) |
| **Wikimedia Commons** | **Per file**, mixed CC0 / PD / CC-BY / CC-BY-SA [S] | MediaWiki API; no CC0 filter verified [U] | Only via Openverse; do not query directly |
| **Sonniss GDC bundles** | **No.** Custom "royalty-free" licence v2.0 (27 Aug 2026) [O, https://sonniss.com/gdc-bundle-license/] | None (bulk bundle) | **Reject.** No attribution, but may not "distribute, publish, sub-license, or supply the sound effects as sound effects", alone or in a library/asset pack, without written permission; AI-training use prohibited [O] |
| **Pixabay** | **No.** Pixabay Content License: no standalone redistribution of unchanged files, no bulk/systematic copying [O, https://pixabay.com/service/license-summary/; S for bulk clause]. Pre-2019 content CC0 is third-party only [S] | **Images and videos only**, no audio [O, https://pixabay.com/api/docs/] | **Reject** |
| **Mixkit** | **No.** Own "Sound Effects Free License" and "Stock Music Free License" [O, https://mixkit.co/license/]; licence texts not retrieved [U] | None known [U] | **Reject** (custom licence, terms unverified) |
| **Zapsplat** | **No**, except sounds individually marked CC0. Free accounts must credit Zapsplat; MP3 only; redistribution of files forbidden; login needed [S, https://www.zapsplat.com/license-type/standard-license/ via search; page returned 403] | None found [U] | **Reject** |
| **BBC Sound Effects** | **No.** RemArc licence: personal, educational, research use only [S]; site blocked our fetcher [U] | Site search UI only [U] | **Reject** (no commercial/game use) |
| **Incompetech** (Kevin MacLeod) | **No.** CC BY 4.0, credit required; "all of this music is copyrighted" [O, https://incompetech.com/music/royalty-free/faq.html] | None | Reject (attribution) |
| **FreePD** | Was public domain; **site permanently closed** (2008–2025) [O, https://freepd.com/]. A third-party mirror (en.freepd.cn) claims 1,046 CC0 tracks [S] | — | Do not use the mirror: provenance unverifiable |
| **Free Music Archive** | Per track; API reported shut down, hotlinking disallowed [S, GitHub issue snippet] | Reportedly none | Skip |
| **ccMixter** | Mostly CC-BY / CC-BY-NC [S] | Old query API [S] | Skip |
| **Internet Archive** | Per item (`licenseurl`) [U]; the metadata docs fetched do not cover licence fields or automated-access terms [U] | Yes | Skip for v1; revisit for public-domain music |

Two surprises: **Pixabay is "free" but not CC0 and forbids standalone redistribution** [O] (Mixkit is also not CC0 — it
uses its own custom licences; a third-party quote suggests similar redistribution limits [S], but the licence text
was not retrieved [U]), and **Pixabay's API has no audio at all**. Exported
games ship the files, which is why custom "free to use" licences are not acceptable as a default here.

## 3. Per-source notes

### 3.1 Kenney (primary)
- **Licence:** "all game assets on the asset pages are public domain licensed (CC0)"; commercial use allowed;
  "Attribution is not required" [O, https://kenney.nl/support]. Each pack page links CC0 1.0 [O], e.g.
  https://kenney.nl/assets/impact-sounds, https://kenney.nl/assets/ui-audio, https://kenney.nl/assets/digital-audio.
  Each zip also contains a licence file (per the support page) [O]; the engine should read it and store it.
- **Catalogue size:** the Audio category lists 10 packs: Casino Audio, Sci-fi Sounds, Interface Sounds, Impact Sounds,
  Voiceover Pack (Fighter), Voiceover Pack, Music Jingles, RPG Audio, Digital Audio, UI Audio [O,
  https://kenney.nl/assets/category:Audio]. Asset counts read from pack pages [O]: Impact Sounds 130, Music Jingles 85,
  Digital Audio 60, UI Audio 50. A third-party index lists ~730 files over the 10 packs [S].
- **Formats and sizes:** the pack pages state neither. A third-party index and mirror report OGG [S]; sizes **unverified**
  (measure when curating). Games get OGG directly, no conversion.
- **API / automation:** none. Pack pages show "Download" as an on-page anchor [O]; direct zips follow
  `https://kenney.nl/media/pages/assets/<pack>/<hash>-<timestamp>/kenney_<pack>.zip` [S]. Hence the mirror advice in §1.
- **Fit:** UI, impact, retro/digital, casino and RPG sounds cover most casual-game SFX. Voice packs are fighter/announcer
  barks, useful for some genres. No ambience or long music.
- **Contact/UA:** none required [U beyond the absence of any rule on the support page]. Download once with a generic UA.

### 3.2 OpenGameArt (curated packs only)
- Accepted licences include CC0, CC-BY, CC-BY-SA, GPL/LGPL, OGA-BY, WTFPL and public domain; "assume all work requires
  attribution unless the author says otherwise" [S, https://opengameart.org/content/faq via search]. CC0 is identified by
  the licence badge on each asset page; uploaders are asked to link the source of CC0 art they did not make [S], so a CC0
  badge is a claim by the uploader, not a guarantee of authorship.
- No official API found [U]; an automated fetch of the FAQ got HTTP 403 [U]. Do not build a crawler.
- Use: a maintainer picks specific CC0 SFX/music packs, records the asset page, author and CC0 badge, downloads once,
  and adds them to the catalogue. A third-party repo mirrors 8 such packs (~707 files, WAV/FLAC/AIFF) with per-pack
  authors [S]; treat it only as a list of candidates, re-check each on OGA.

### 3.3 Freesound (why not direct)
- Strengths: huge, per-file licence field, server-side filter `filter=license:"Creative Commons 0"`, duration filter
  `duration:[0.1 TO 0.3]` [O, https://freesound.org/docs/api/resources_apiv2.html]. Search returns `license` and
  `username` by default [O]. CC0 was 72% of new uploads in 2025 [S, https://blog.freesound.org/?p=2347].
- **Blockers:** (1) a token needs a Freesound account and an application credential from
  https://freesound.org/apiv2/apply [O, authentication page]; keys are per application, must stay private, and may be
  revoked if shared [O, https://freesound.org/help/tos_api/], so we cannot ship one shared key in a desktop app. (2)
  **Original downloads require OAuth2 with end-user login**; only previews skip OAuth [O,
  https://freesound.org/docs/api/overview.html]. (3) The API terms prohibit "robots, spiders, scraping or other
  technology to access or use Content" and full database copies; intermediate copies must be deleted when no longer
  needed [O, tos_api]. Commercial API use is negotiated case by case [O]. (4) Previews are lossy: `preview-hq-mp3` ~128 kbps,
  `preview-hq-ogg` ~192 kbps [O].
- Limits: 60 requests/min, 2,000/day; originals 30/min, 500/day [O].
- A per-user sign-up flow breaks the "no keys, no sign-ups" rule, so Freesound is reached only indirectly via Openverse
  (open point 3 in §1).

### 3.4 Openverse (fallback)
- Endpoint `GET https://api.openverse.org/v1/audio/`; `license` accepts `cc0`, `pdm`, `by`, ...; `source` values include
  `freesound`, `wikimedia_audio`, `jamendo`; example `?q=rain&license=cc0&page_size=1` works with no key [S,
  search snippet citing the live API; https://api.openverse.org/v1/]. Result fields include `license`, `license_url`,
  `creator`, `foreign_landing_url`, `url`, `filetype`, `filesize`, `duration`, `alt_files` [S,
  https://docs.openverse.org/meta/media_properties/api.html]. For Freesound items `url` is the public HQ MP3 preview and
  `alt_files` points at the gated original [S, GitHub PR snippet]. Fields can be null (e.g. `filesize`) [S].
- **Limits:** anonymous 20/min and 200/day, `page_size` max 20 [S, WordPress/openverse GitHub issue snippet]; registered
  apps get a `standard` tier by authenticating, `enhanced` is granted selectively [O,
  https://docs.openverse.org/api/reference/authentication_and_throttling.html]; exact numbers [U]. Registration
  (POST `/v1/auth_tokens/register/`) asks for an **email**, which we must not send, so stay anonymous [S].
- **Terms** [O, https://docs.openverse.org/terms_of_service.html]: "You must not scrape the content in the Openverse
  catalog"; follow rate limits; do not use several machines to get round limits; "Openverse ... doesn't verify licensing
  status"; "Apps built with the API must clearly state they were made using Openverse and aren't endorsed or certified
  by it"; Openverse may charge for commercial or heavy use and may end access at any time. A UA/contact requirement is not
  stated on the pages read [U].
- **Verification at download time:** (1) filter `license=cc0|pdm` server-side, (2) require the item's `license` to be
  CC0/PDM again client-side (and `license_url`, when present — the fetched docs show it as optional metadata, so don't
  depend on it), (3) for `source=freesound` re-fetch the Freesound sound page's licence
  line (a single page fetch per approved file, no crawl) and refuse on mismatch; for Wikimedia re-read the file page's
  licence template. Store all evidence (§5).
- **Privacy:** the query string leaves the machine. Send only the short generic phrase the engine builds ("coin pickup"),
  never the game description, and show the user the phrases before the first call.

### 3.5 Wikimedia Commons (only via the fallback)
- Mixed CC0, PD, CC-BY, CC-BY-SA by file; sound-effect files tagged "(cc-by) (freesound)" exist in the category [S,
  https://commons.wikimedia.org/wiki/Category:Audio_files_of_sound_effects]. CC-BY-SA needs credit and share-alike [S].
- API access requires a descriptive User-Agent **with contact information** or the client falls to the lowest rate class
  (10 vs 200 requests/min) [S, https://foundation.wikimedia.org/wiki/Policy:Wikimedia_Foundation_User-Agent_Policy and
  https://www.mediawiki.org/wiki/Wikimedia_APIs/Rate_limits]. If we ever call it, the contact must be the **product's**
  address, never the user's. `extmetadata` returns formatted licence data but the fetched docs did not list the key names
  [U, https://www.mediawiki.org/wiki/API:Imageinfo]. No server-side CC0 filter verified [U]. Hence: Openverse's
  `wikimedia_audio` source only.

### 3.6 Rejected, in one line each
- **Sonniss:** see §2; the restriction on supplying files "as sound effects" in any "library, sample pack, asset pack"
  means our app downloading and handing them to users' games is outside the licence without written permission [O].
- **Pixabay:** standalone distribution and bulk/systematic copying prohibited [O/S]; the API has no audio [O].
- **Zapsplat:** attribution for free accounts, no redistribution, account-gated, MP3 only [S].
- **BBC:** RemArc, personal/educational/research only [S].

## 4. Approaches compared

| Criterion | (a) Engine search over one API (Openverse, CC0 filter) | (b) Curated CC0 catalogue (Kenney + hand-picked OGA) | (c) Hybrid: (b) default, (a) on a miss |
|---|---|---|---|
| Licence certainty | Per item, aggregator disclaims accuracy; uploader may not own rights; needs upstream re-check | Highest: author-published CC0, vetted once by a person | (b) for hits, (a) rules for misses |
| Keys / sign-ups | None (anonymous) | None | None |
| Offline / determinism | No: live results change, limits 200/day | **Yes**: pinned sha256 index, stable ranking | Mostly |
| Privacy | Query text leaves the machine | **Nothing sent** after one download | Only on a miss, with consent |
| Disk size | Per game, small | One-off pack download; size TBD (est. tens of MB, unverified) | Same |
| Quality | Mixed; Freesound previews are lossy 128–192 kbps | Consistent game-ready OGG [S] | Mixed |
| Coverage | Huge SFX, thin music | ~730 Kenney SFX/voices + jingles; no long music | Best |
| Maintenance | API/terms drift, throttling | We curate; licence changes can't surprise us | Both |
| Bot interface | Free-text query → ranked list | Tags/description → local match | Same call |

**Pick (c) with (b) as the default path and (a) behind a second consent.** If only one is built first, build (b).

## 5. Engine tool surface (sketch)

All tools run in the engine utility process; the bot never gets network access. They refuse unless the game has a recorded
user approval (`soundsConsent: 'catalogue' | 'catalogue+online' | 'none'`).

```ts
// Bot-visible (via the engine's tool bridge)
sounds.search({ query: string,            // "short coin pickup", "wooden door creak"
                kind: 'sfx' | 'music',
                maxSeconds?: number,      // default 4 for sfx, 90 for music
                limit?: number })         // default 5, max 10
  -> { candidates: Array<{ id, title, tags, durationMs, bytes, licence: 'CC0-1.0'|'PDM-1.0',
                           author, origin: 'catalogue'|'openverse' }>, note?: string }

sounds.fetch({ id: string, name?: string }) // name = target filename stem in sounds/
  -> { path: 'sounds/coin-pickup.ogg', durationMs, creditsUpdated: true }
```

- **Matching (catalogue):** tokenise query; score = tag hits (weighted) + filename/category hits + duration fit;
  deterministic tie-break by `id`. Synonym table kept in the index (coin ~ pickup ~ collect). Descriptions are written at
  curation time; no model call is needed at runtime.
- **Fetch pipeline:** copy (catalogue) or download (fallback, HTTPS, hosts allow-listed, 5 MB cap, redirects limited) →
  **same checks as user uploads** (size limit, magic-byte sniff: `OggS`, `ID3`/MPEG sync, `RIFF…WAVE`; extension must
  match; reject anything else) → sha256 → write to the game's `sounds/` → append a provenance record → refresh
  `sounds/CREDITS.json`. Fallback items are refused if licence evidence is missing or not CC0/PDM.
- **Engine-internal (not bot-visible):** `sounds.catalogue.install` (consent-gated, one-off pack download + verify),
  `sounds.catalogue.status`, `sounds.revoke(gameId)` (removes files and records).
- **Network egress:** catalogue install talks only to the pinned mirror host(s); the fallback talks only to
  `api.openverse.org`, the upstream file host and, for licence re-checks, the upstream landing page. UA is a generic
  `CharacterEngine/<version>` with no contact or user detail (the product contact is added only if a service demands it).

### Provenance record (one per file; stored in `sounds/CREDITS.json` and the game manifest)

```ts
type SoundProvenance = {
  file: string;                 // 'sounds/coin-pickup.ogg'
  sha256: string; bytes: number; durationMs: number; mime: 'audio/ogg'|'audio/mpeg'|'audio/wav';
  title: string;
  author: string;               // creator as stated by the source
  authorUrl?: string;
  sourceUrl: string;            // upstream landing page of the file or pack (e.g. the Kenney pack page)
  downloadUrl: string;          // exact URL fetched (our mirror zip or the preview URL) — kept apart from sourceUrl
  licence: 'CC0-1.0' | 'PDM-1.0';
  licenceUrl: string;           // https://creativecommons.org/publicdomain/zero/1.0/
  licenceEvidence: {            // how the engine established the licence
    kind: 'pack-licence-file' | 'api-field' | 'upstream-page';
    url: string; value: string; checkedAt: string;   // ISO 8601
  };
  origin:
    | { catalogue: string; packId: string; packSha256: string; entryPath: string }
    | { api: 'openverse'; itemId: string; upstream: 'freesound'|'wikimedia_audio'|'jamendo' };
  retrievedAt: string;          // ISO 8601
  approval: { by: 'user'; at: string; scope: 'catalogue' | 'catalogue+online' };
  engineVersion: string;
};
```

CC0 needs no credit, but the record is kept regardless (the requirement) and the export may offer a "credits" screen.
Files from the Openverse fallback also add the "made using Openverse, not endorsed or certified by it" line to the
game's credits (Openverse terms, §3.4).

## 6. Residual risks

- CC0 is the uploader's declaration. Kenney is the author, so risk is lowest; OGA/Freesound/Wikimedia items can be
  mis-labelled re-uploads. Mitigation: prefer author-published packs, record evidence, and make `sounds.revoke` cheap.
- Kenney zip URLs and the third-party index may be stale; re-verify at curation time and mirror the zips.
- Openverse anonymous limits and terms can change; treat the fallback as best-effort and non-blocking for a build.
- Not verified here: Kenney pack sizes and file formats, the licence file inside each zip, OpenGameArt API absence,
  Mixkit licence text, Zapsplat and BBC pages (blocked), Internet Archive licence fields, Openverse registered limits and UA rules.

## 7. Sources

- https://kenney.nl/support · https://kenney.nl/assets/category:Audio · https://kenney.nl/assets/impact-sounds ·
  https://kenney.nl/assets/music-jingles · https://kenney.nl/assets/ui-audio · https://kenney.nl/assets/digital-audio
- https://github.com/Mcamento8/open-game-sfx-index/blob/main/SOURCES.md (third-party, [S])
- https://opengameart.org/content/faq (via search) · https://opengameart.org/content/oga-by-30-faq
- https://freesound.org/docs/api/overview.html · https://freesound.org/docs/api/resources_apiv2.html ·
  https://freesound.org/docs/api/authentication.html · https://freesound.org/help/tos_api/
- https://api.openverse.org/v1/ · https://docs.openverse.org/terms_of_service.html ·
  https://docs.openverse.org/api/reference/authentication_and_throttling.html ·
  https://docs.openverse.org/meta/media_properties/api.html
- https://sonniss.com/gdc-bundle-license/ · https://pixabay.com/service/license-summary/ · https://pixabay.com/api/docs/ ·
  https://mixkit.co/license/ · https://www.zapsplat.com/license-type/standard-license/ ·
  https://incompetech.com/music/royalty-free/faq.html · https://freepd.com/
- https://foundation.wikimedia.org/wiki/Policy:Wikimedia_Foundation_User-Agent_Policy ·
  https://www.mediawiki.org/wiki/Wikimedia_APIs/Rate_limits · https://www.mediawiki.org/wiki/API:Imageinfo ·
  https://commons.wikimedia.org/wiki/Category:Audio_files_of_sound_effects
