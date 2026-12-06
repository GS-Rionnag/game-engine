# create

The TypeScript and Vite settings a PixiJS v8 project needs.
<!-- studio-kit: removed the scaffolding/`create pixi.js`/adding-`pixi.js` wording from this intro (see Scaffolding below) -->

## Scaffolding

Not available in the studio: the studio provides the project and its toolchain.
<!-- studio-kit: removed the `npm create pixi.js@latest` / `npm install` / `npm run dev` scaffolding commands, the CLI notes, the template table and the `npx vite preview` note (no CLI, installs or network in the studio) -->

## Top-level `await app.init()` in Vite production builds

On Vite 6 and earlier, top-level `await` works in dev but `vite build` fails with "Top-level await is not available in the configured target environment", because the default build target is es2020. Wrap the init in an async IIFE, which works on every version:

```ts
import { Application } from "pixi.js";

(async () => {
  const app = new Application();
  await app.init({ resizeTo: window });
  document.body.appendChild(app.canvas);
})();
```

Vite 7+ builds top-level `await` as is, and on older Vite `build: { target: "es2022" }` (or later) also fixes it.

## TypeScript setup

PixiJS's type declarations depend on the WebGPU types; where they come from depends on the TypeScript version.

- **TypeScript 5:** no WebGPU types are built in, so PixiJS adds `@webgpu/types` for you. No setup needed.
- **TypeScript 6 and 7:** the WebGPU types are in the built-in `"dom"` library, but up to TypeScript 6.0.3 and 7.0.2 it lacks the WebGPU flag constants (`GPUBufferUsage`, `GPUColorWrite`, `GPUMapMode`, `GPUShaderStage`, `GPUTextureUsage`), so raw WebGPU code using them fails with `Cannot find name 'GPUTextureUsage'` (`TS2552`). The studio toolchain supplies the DOM types, so no setup is needed here; for reference, the fix elsewhere is `@types/web` 0.0.352 or later with `"dom"` dropped from `lib` and `"@types/web"` added to `types`:

<!-- studio-kit: removed `npm install --save-dev @types/web` (no installs in the studio; the studio supplies the toolchain) -->

```json
{
  "compilerOptions": {
    "lib": ["esnext"],
    "types": ["@types/web"]
  }
}
```

On TypeScript 6 and 7, remove `"@webgpu/types"` from `types` (keep any other entries): it declares the built-in WebGPU types a second time, which with `skipLibCheck: false` produces dozens of conflicting-declaration errors inside `lib.dom.d.ts` and `@webgpu/types`. Adding it back for the flag constants only compiles with `skipLibCheck: true`.

Use `"moduleResolution": "bundler"` with a bundler (with `"module": "esnext"`), or `"nodenext"` otherwise. `"node"` (also called `"node10"`) ignores the `exports` field in PixiJS's `package.json`, so `import 'pixi.js/advanced-blend-modes'` and other subpath imports don't resolve; TypeScript 6 reports `TS2882` for them and deprecates the setting (`TS5107`), and TypeScript 7 removes it (`TS5108`).
