// The game's assets. Files under assets/ and sounds/ reach code only by a static import here (binary files arrive as
// bytes; .svg, .glsl and .wgsl as text; .json as data), then `ce.assets.*` turns them into handles before frame 0:
//
//   import heroPng from "../../assets/hero.png";
//   export const ASSETS = { hero: heroPng } as const;
//
// The starter game draws with code only, so it imports nothing.
export const ASSETS = {} as const;
