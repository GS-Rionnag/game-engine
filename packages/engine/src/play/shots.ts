/**
 * The shot store (Q1 C24): every `game_look` picture, content-addressed. A shot is a PNG at most 640 px wide (main
 * downscales before it encodes, S3 risk 9) kept in the project's blob store; its `shotId` is the blob hash, so an
 * `EvidenceRef` `{kind: "shot", shotId}` resolves with one `has`. Bytes from the window are untrusted: the store checks
 * the PNG signature, the IHDR size and the byte cap before it keeps anything.
 */
import type { Sha256, ShotRegion } from "@ce/contracts";
import type { BlobStore } from "../project/blob-store";

export const MAX_SHOT_WIDTH = 640;
/** A 640 px wide PNG of a busy frame is well under this. */
const MAX_SHOT_BYTES = 1536 * 1024;
const MAX_SHOT_HEIGHT = 4096;

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The PNG's size from its IHDR chunk, or undefined when `b` is not a PNG. */
export function pngSize(b: Uint8Array): { width: number; height: number } | undefined {
  if (b.length < 33) return undefined;
  for (let i = 0; i < SIGNATURE.length; i++) if (b[i] !== SIGNATURE[i]) return undefined;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  // The first chunk is IHDR, 13 bytes long.
  if (view.getUint32(8) !== 13) return undefined;
  if (String.fromCharCode(b[12] ?? 0, b[13] ?? 0, b[14] ?? 0, b[15] ?? 0) !== "IHDR")
    return undefined;
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (width < 1 || height < 1) return undefined;
  return { width, height };
}

/** Whether `r` is a non-empty region inside a `width × height` viewport. */
export function regionInside(r: ShotRegion, viewport: { width: number; height: number }): boolean {
  return r.w >= 1 && r.h >= 1 && r.x + r.w <= viewport.width && r.y + r.h <= viewport.height;
}

export interface ShotStore {
  /** Checks and keeps a PNG; answers its shot id. Throws on anything that is not a ≤ 640 px wide PNG under the cap. */
  put(png: Uint8Array): Promise<string>;
  has(shotId: string): Promise<boolean>;
}

const SHA256 = /^[0-9a-f]{64}$/;

export function shotStore(blobs: Pick<BlobStore, "put" | "has">): ShotStore {
  return {
    async put(png) {
      if (png.length > MAX_SHOT_BYTES) throw new Error("the picture is too large");
      const size = pngSize(png);
      if (size === undefined) throw new Error("the picture is not a PNG");
      if (size.width > MAX_SHOT_WIDTH || size.height > MAX_SHOT_HEIGHT) {
        throw new Error(`the picture is wider than ${MAX_SHOT_WIDTH} px`);
      }
      const { hash } = await blobs.put(png);
      return hash;
    },
    has: (id) => (SHA256.test(id) ? blobs.has(id as Sha256) : Promise.resolve(false)),
  };
}
