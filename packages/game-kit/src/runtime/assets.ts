// Assets (plan item 33). Assets reach game code only by static import (binary → `Uint8Array`; `.svg`, `.glsl`, `.wgsl`
// as text; `.json` as JSON; the bundled total is capped at build time). `ce.assets.*` turns those bytes into engine
// handles, and only before frame 0: `bootGame` waits for every pending asset before the game is ready, then seals
// the loader, so a late load can never race the sim. Any failed call before frame 0 (bad bytes, type or decode)
// fails the boot through `idle()`, even if game code swallowed the promise. Decoding is injected (`browserAssetEnv` in the player; fakes in
// tests). No network: bytes only, never URLs.
// Runs inside the game sandbox: no imports, no Node APIs.

/** What `ce.assets.image` resolves to (an `ImageBitmap` in the player). */
export type ImageHandle = object;
/** What `ce.assets.sound` resolves to (an `AudioBuffer` in the player). */
export type SoundHandle = object;

export interface AssetEnv {
  decodeImage(bytes: Uint8Array, mime: ImageMime): Promise<ImageHandle>;
  decodeAudio(bytes: Uint8Array): Promise<SoundHandle>;
  loadFont(bytes: Uint8Array, family: string): Promise<void>;
}

const IMAGE_MIMES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export type ImageMime = (typeof IMAGE_MIMES)[number];

/** One asset's byte cap (the bundle-wide cap is enforced at build time). */
const ASSET_BYTES_MAX = 16 * 1024 * 1024;
const FONT_FAMILY = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,63}$/;

export interface Assets {
  image(bytes: Uint8Array, mime: string): Promise<ImageHandle>;
  sound(bytes: Uint8Array): Promise<SoundHandle>;
  font(bytes: Uint8Array, family: string): Promise<void>;
  /** Loads not settled yet. */
  pending(): number;
  /** Resolves when nothing is pending; rejects with the first failure. */
  idle(): Promise<void>;
  /** After this every call rejects: assets are made before frame 0. */
  seal(): void;
}

const startsWith = (b: Uint8Array, sig: readonly number[], at = 0): boolean =>
  sig.every((v, i) => b[at + i] === v);

/** Checks the magic bytes match the declared image type (a mislabelled file fails early and clearly). */
export function sniffImage(b: Uint8Array, mime: ImageMime): boolean {
  switch (mime) {
    case "image/png":
      return startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "image/jpeg":
      return startsWith(b, [0xff, 0xd8, 0xff]);
    case "image/gif":
      return startsWith(b, [0x47, 0x49, 0x46, 0x38]);
    case "image/webp":
      return startsWith(b, [0x52, 0x49, 0x46, 0x46]) && startsWith(b, [0x57, 0x45, 0x42, 0x50], 8);
  }
}

export function createAssets(env: AssetEnv): Assets {
  let sealed = false;
  let inFlight = 0;
  let failure: unknown;
  let waiters: { resolve(): void; reject(e: unknown): void }[] = [];

  const settle = (): void => {
    if (inFlight > 0) return;
    const w = waiters;
    waiters = [];
    for (const x of w) failure === undefined ? x.resolve() : x.reject(failure);
  };

  const track = <T>(
    what: string,
    bytes: unknown,
    run: (b: Uint8Array) => Promise<T>,
  ): Promise<T> => {
    if (sealed)
      return Promise.reject(new Error(`ce.assets.${what}: assets must be created before frame 0`));
    inFlight++;
    let p: Promise<T>;
    try {
      if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
        throw new TypeError(`ce.assets.${what}: pass the imported bytes (a non-empty Uint8Array)`);
      }
      if (bytes.byteLength > ASSET_BYTES_MAX) {
        throw new RangeError(`ce.assets.${what}: asset exceeds ${ASSET_BYTES_MAX} bytes`);
      }
      p = run(bytes);
    } catch (e) {
      p = Promise.reject(e);
    }
    return p.then(
      (v) => {
        inFlight--;
        settle();
        return v;
      },
      (e: unknown) => {
        inFlight--;
        failure ??= e;
        settle();
        throw e;
      },
    );
  };

  return Object.freeze({
    image(bytes: Uint8Array, mime: string) {
      return track("image", bytes, (b) => {
        if (!(IMAGE_MIMES as readonly string[]).includes(mime)) {
          throw new TypeError(`ce.assets.image: mime must be one of ${IMAGE_MIMES.join(", ")}`);
        }
        if (!sniffImage(b, mime as ImageMime)) {
          throw new TypeError(`ce.assets.image: the bytes are not a ${mime} file`);
        }
        return env.decodeImage(b, mime as ImageMime);
      });
    },
    sound: (bytes: Uint8Array) => track("sound", bytes, (b) => env.decodeAudio(b)),
    font(bytes: Uint8Array, family: string) {
      return track("font", bytes, (b) => {
        if (typeof family !== "string" || !FONT_FAMILY.test(family)) {
          throw new TypeError(
            "ce.assets.font: family must be 1-64 letters, digits, spaces, _ or -",
          );
        }
        return env.loadFont(b, family);
      });
    },
    pending: () => inFlight,
    idle: () =>
      new Promise<void>((resolve, reject) => {
        waiters.push({ resolve, reject });
        settle();
      }),
    seal() {
      sealed = true;
    },
  });
}

/** The parts of the player window `browserAssetEnv` uses. */
export interface BrowserAssetHost {
  Blob: new (parts: BlobPart[], opts?: { type?: string }) => Blob;
  createImageBitmap(blob: Blob): Promise<ImageHandle>;
  FontFace: new (family: string, source: ArrayBuffer) => { load(): Promise<unknown> };
  document: { fonts: { add(face: unknown): unknown } };
}

/** Decoding with the browser's own APIs (`decodeAudioData` needs the game's AudioContext). */
export function browserAssetEnv(
  host: BrowserAssetHost,
  audio: { decodeAudioData(data: ArrayBuffer): Promise<SoundHandle> } | undefined,
): AssetEnv {
  const copy = (b: Uint8Array): ArrayBuffer => b.slice().buffer as ArrayBuffer;
  return {
    decodeImage: (b, mime) => host.createImageBitmap(new host.Blob([copy(b)], { type: mime })),
    decodeAudio: (b) =>
      audio === undefined
        ? Promise.reject(new Error("ce.assets.sound: no AudioContext in this build"))
        : audio.decodeAudioData(copy(b)),
    async loadFont(b, family) {
      const face = new host.FontFace(family, copy(b));
      await face.load();
      host.document.fonts.add(face);
    },
  };
}
