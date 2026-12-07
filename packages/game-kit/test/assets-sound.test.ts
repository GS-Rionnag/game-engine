import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { type AssetEnv, browserAssetEnv, createAssets, sniffImage } from "../src/runtime/assets";
import { createRng } from "../src/runtime/rng";
import { createSound, ZZFX_SAMPLE_RATE, zzfxSamples } from "../src/runtime/sound";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
const GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);

function env(overrides: Partial<AssetEnv> = {}): AssetEnv & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    decodeImage: async (_b, mime) => {
      calls.push(`image:${mime}`);
      return { w: 1 };
    },
    decodeAudio: async (b) => {
      calls.push(`sound:${b.byteLength}`);
      return { buffer: true };
    },
    loadFont: async (_b, family) => {
      calls.push(`font:${family}`);
    },
    ...overrides,
  };
}

describe("assets", () => {
  it("sniffs image magic bytes", () => {
    expect(sniffImage(PNG, "image/png")).toBe(true);
    expect(sniffImage(JPG, "image/jpeg")).toBe(true);
    expect(sniffImage(GIF, "image/gif")).toBe(true);
    expect(sniffImage(WEBP, "image/webp")).toBe(true);
    expect(sniffImage(JPG, "image/png")).toBe(false);
    expect(sniffImage(PNG.slice(0, 3), "image/png")).toBe(false);
  });

  it("decodes imported bytes, tracks pending loads, and seals before frame 0", async () => {
    const e = env();
    const a = createAssets(e);
    const p = Promise.all([
      a.image(PNG, "image/png"),
      a.sound(new Uint8Array(4)),
      a.font(PNG, "Pixel Sans"),
    ]);
    expect(a.pending()).toBe(3);
    await a.idle();
    expect(a.pending()).toBe(0);
    expect(await p).toEqual([{ w: 1 }, { buffer: true }, undefined]);
    expect(e.calls).toEqual(["image:image/png", "sound:4", "font:Pixel Sans"]);
    a.seal();
    await expect(a.image(PNG, "image/png")).rejects.toThrow(/before frame 0/);
  });

  it("refuses bad input: no bytes, URLs, unknown types, mislabelled files, odd font names", async () => {
    const a = createAssets(env());
    await expect(a.image(new Uint8Array(), "image/png")).rejects.toThrow(/non-empty Uint8Array/);
    await expect(a.image("https://x/y.png" as never, "image/png")).rejects.toThrow(/Uint8Array/);
    await expect(a.image(PNG, "image/svg+xml")).rejects.toThrow(/mime must be one of/);
    await expect(a.image(JPG, "image/png")).rejects.toThrow(/not a image\/png file/);
    await expect(a.font(PNG, "../evil")).rejects.toThrow(/family/);
    await expect(a.idle()).rejects.toThrow(/non-empty Uint8Array/); // the first failure fails the boot
  });

  it("idle() rejects with the first decode failure", async () => {
    const a = createAssets(env({ decodeAudio: () => Promise.reject(new Error("corrupt")) }));
    a.sound(new Uint8Array(2)).catch(() => {});
    await expect(a.idle()).rejects.toThrow(/corrupt/);
  });

  it("browserAssetEnv uses the injected window APIs on a copy of the bytes", async () => {
    const seen: unknown[] = [];
    class FakeBlob {
      constructor(
        readonly parts: unknown[],
        readonly opts: { type?: string },
      ) {}
    }
    class FakeFace {
      constructor(
        readonly family: string,
        readonly src: ArrayBuffer,
      ) {}
      load = async () => this;
    }
    const host = {
      Blob: FakeBlob as never,
      createImageBitmap: async (b: unknown) => {
        seen.push(b);
        return { bmp: 1 };
      },
      FontFace: FakeFace as never,
      document: { fonts: { add: (f: unknown) => seen.push(f) } },
    };
    const decodeAudioData = vi.fn(async (_d: ArrayBuffer) => ({ ab: 1 }));
    const e = browserAssetEnv(host, { decodeAudioData });
    expect(await e.decodeImage(PNG, "image/png")).toEqual({ bmp: 1 });
    expect((seen[0] as FakeBlob).opts.type).toBe("image/png");
    expect(await e.decodeAudio(PNG)).toEqual({ ab: 1 });
    expect(decodeAudioData.mock.calls[0]?.[0]).not.toBe(PNG.buffer);
    await e.loadFont(PNG, "Pixel");
    expect((seen[1] as FakeFace).family).toBe("Pixel");
    await expect(browserAssetEnv(host, undefined).decodeAudio(PNG)).rejects.toThrow(
      /no AudioContext/,
    );
  });
});

describe("sound (vendored ZzFX 1.4.0)", () => {
  // Reference values from upstream ZzFX.js 1.4.0 `ZZFX.buildSamples` with Math.random stubbed to 0.25.
  const U = undefined;
  const REFERENCE: { p: (number | undefined)[]; n: number; sum: number; s: number[] }[] = [
    {
      p: [],
      n: 4419,
      sum: 32.36931500512583,
      s: [0.08361959457397461, -0.5849326252937317, -0.5008297562599182, 0.000015785564755788073],
    },
    {
      p: [1, 0.05, 440, U, 0.1, 0.2, 1],
      n: 13239,
      sum: -3.9619570218809974,
      s: [0.8911564350128174, -0.08843537420034409, -0.41704967617988586, 0.000012618199434655253],
    },
    {
      p: [
        0.8,
        U,
        300,
        0.01,
        0.05,
        0.3,
        2,
        1.5,
        5,
        1,
        50,
        0.02,
        0.05,
        0.3,
        2,
        0.2,
        0.03,
        0.7,
        0.05,
        0.3,
        900,
      ],
      n: 19404,
      sum: -0.057040554129343946,
      s: [
        -0.016584455966949463, -0.052563466131687164, -0.04012693837285042, -0.012524640187621117,
      ],
    },
    {
      p: [1, 0, 200, U, 0.02, 0.1, 5, 0.3, U, U, U, U, U, U, U, U, U, U, U, U, -400],
      n: 5301,
      sum: -2142.6375188165403,
      s: [-0.7404857277870178, -1.22318434715271, -0.5167966485023499, -0.0005874273483641446],
    },
    {
      p: [1, 0.1, 120, U, 0.1, 0.1, 4, 1, U, U, U, U, 0.02, U, U, U, 0.01],
      n: 9270,
      sum: -50.510355282894025,
      s: [-0.4550001323223114, 0.13370837271213531, -0.3617202043533325, 0.00005095196684123948],
    },
  ];

  it.each(REFERENCE.map((r, i) => [i, r] as const))(
    "matches upstream buildSamples (set %i)",
    (_i, r) => {
      const b = zzfxSamples(r.p, () => 0.25);
      expect(b.length).toBe(r.n);
      let sum = 0;
      for (const v of b) sum += v;
      expect(sum).toBeCloseTo(r.sum, 6);
      expect([b[100], b[1000], b[b.length >> 1], b[b.length - 1]]).toEqual(r.s);
    },
  );

  it("keeps the MIT header and has no Math.random", () => {
    const src = readFileSync(join(import.meta.dirname, "../src/runtime/sound.ts"), "utf8");
    expect(src).toContain("ZzFX MIT License");
    expect(src).toContain("Copyright (c) 2019 - Frank Force");
    expect(src.replace(/\/\/.*$/gm, "")).not.toMatch(/Math\.random/);
  });

  it("plays procedural sounds through a gain node, using the injected randomness; mute silences", () => {
    const log: string[] = [];
    const audio = {
      destination: "dest",
      createBuffer: (ch: number, len: number, rate: number) => {
        log.push(`buffer ${ch} ${len} ${rate}`);
        return { getChannelData: () => new Float32Array(len) };
      },
      createBufferSource: () => ({
        buffer: null as unknown,
        connect: (n: unknown) => log.push(`src→${(n as { id: string }).id}`),
        start: () => log.push("start"),
      }),
      createGain: () => ({
        id: "gain",
        gain: { value: 0 },
        connect: (n: unknown) => log.push(`gain→${String(n)}`),
      }),
    };
    const rng = createRng(1);
    const random = vi.fn(() => rng.next());
    const s = createSound({ audio, random });
    s.zzfx(1, 0.05, 330, 0, 0.01, 0.01);
    expect(random).toHaveBeenCalledOnce();
    expect(log).toEqual([
      `buffer 1 ${zzfxSamples([1, 0.05, 330, 0, 0.01, 0.01], () => 0.5).length} ${ZZFX_SAMPLE_RATE}`,
      "gain→dest",
      "src→gain",
      "start",
    ]);
    s.setMuted(true);
    expect(s.isMuted()).toBe(true);
    s.zzfx(1);
    s.play({});
    expect(log).toHaveLength(4);
    s.setMuted(false);
    s.play({}, 0.5);
    expect(log).toHaveLength(7);
    expect(() => s.zzfx(Number.NaN)).toThrow(/finite/);
    expect(() => s.play({}, -1)).toThrow(/volume/);
    // Without audio (headless) every call is a silent no-op.
    expect(() => createSound({ random }).zzfx(1)).not.toThrow();
  });
});
