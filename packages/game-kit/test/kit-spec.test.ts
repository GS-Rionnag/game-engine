import { ENGINE_IDS, ENGINE_PINS } from "@ce/contracts";
import { describe, expect, it } from "vitest";
import {
  allowedSpecifiers,
  CE_FILES,
  isCePath,
  KIT_BRIDGE_FILE,
  KIT_FILES,
  KIT_SCHEMA,
  KIT_TARGETS,
  type KitManifest,
  kitFilesFor,
  resolveSpecifier,
  TEMPLATE_DIRS,
  validateKitManifest,
} from "../src/kit-spec";

const H = "a".repeat(64);

function manifest(): KitManifest {
  return {
    schema: KIT_SCHEMA,
    templateVersion: "1.0.0",
    files: [
      {
        name: "phaser.js",
        sha256: H,
        bytes: 10,
        engine: "phaser",
        specifiers: ["phaser"],
        optional: false,
      },
    ],
    bridge: { sha256: H },
    ce: { "index.ts": H },
    types: { "phaser/index.d.ts": H },
    toolchain: {
      esbuild: "0.28.2",
      esbuildSha256: Object.fromEntries(
        KIT_TARGETS.map((t) => [t, H]),
      ) as KitManifest["toolchain"]["esbuildSha256"],
      typescript: "6.0.3",
      lint: "1",
    },
  };
}

describe("kit file table", () => {
  it("has unique file names and unique specifiers", () => {
    const names = KIT_FILES.map((f) => f.name);
    expect(new Set(names).size).toBe(names.length);
    const specs = KIT_FILES.flatMap((f) => f.specifiers);
    expect(new Set(specs).size).toBe(specs.length);
  });

  it("matches the S2 kit: per-engine base and optional files", () => {
    expect(kitFilesFor("phaser").map((f) => [f.name, f.optional])).toEqual([["phaser.js", false]]);
    expect(kitFilesFor("pixi").map((f) => [f.name, f.optional])).toEqual([
      ["pixi.js", false],
      ["rapier2d.js", true],
    ]);
    expect(kitFilesFor("three").map((f) => [f.name, f.optional])).toEqual([
      ["three.js", false],
      ["three-addons.js", true],
      ["rapier3d.js", true],
    ]);
    expect(kitFilesFor("canvas").map((f) => [f.name, f.optional])).toEqual([["planck.js", true]]);
  });

  it("imports pixi.js/unsafe-eval first (S1 shim order)", () => {
    expect(KIT_FILES.find((f) => f.name === "pixi.js")?.specifiers[0]).toBe("pixi.js/unsafe-eval");
  });

  it("gives every engine's base file its engine's own specifier", () => {
    for (const id of ENGINE_IDS) {
      if (id === "canvas") continue;
      expect(allowedSpecifiers(id)).toContain(id === "pixi" ? "pixi.js" : id);
    }
  });

  it("offers physics only for the engines whose pins list it", () => {
    expect(allowedSpecifiers("pixi")).toContain("@dimforge/rapier2d-compat");
    expect(allowedSpecifiers("pixi")).not.toContain("@dimforge/rapier3d-compat");
    expect(allowedSpecifiers("three")).toContain("@dimforge/rapier3d-compat");
    expect(allowedSpecifiers("phaser")).not.toContain("planck");
    expect(allowedSpecifiers("canvas")).toEqual(["planck"]);
    expect(ENGINE_PINS.canvas.physics).toContain("planck");
  });

  it("never lists KTX2, libs/ decoders or engine internals", () => {
    const all = KIT_FILES.flatMap((f) => f.specifiers);
    expect(all.some((s) => /KTX2|\/libs\/|phaser\/src/.test(s))).toBe(false);
  });
});

describe("resolveSpecifier", () => {
  it("aliases three/examples/jsm to three/addons", () => {
    expect(resolveSpecifier("three/examples/jsm/controls/OrbitControls.js")).toBe(
      "three/addons/controls/OrbitControls.js",
    );
    expect(resolveSpecifier("three")).toBe("three");
  });
});

describe("layout", () => {
  it("has shared + one template folder per engine", () => {
    expect(TEMPLATE_DIRS).toEqual(["shared", ...ENGINE_IDS]);
  });

  it("knows the engine-owned src/ce files", () => {
    expect(CE_FILES.adapter).toBe("src/ce/adapter.ts");
    expect(CE_FILES.worldData).toBe("src/ce/world-data.ts");
    expect(KIT_BRIDGE_FILE).toBe("ce-bridge.js");
    expect(isCePath("src/ce/index.ts")).toBe(true);
    expect(isCePath("SRC/CE/x.ts")).toBe(true);
    expect(isCePath("src/main.ts")).toBe(false);
    expect(isCePath("src/cell/a.ts")).toBe(false);
  });
});

describe("validateKitManifest", () => {
  it("accepts a well-formed manifest", () => {
    expect(validateKitManifest(manifest())).toEqual([]);
  });

  it("rejects non-objects and a wrong schema", () => {
    expect(validateKitManifest(null)).not.toEqual([]);
    expect(validateKitManifest({ ...manifest(), schema: 2 })).toContain("schema must be 1");
  });

  it("rejects bad hashes, sizes and empty versions", () => {
    const m = manifest();
    const bad = {
      ...m,
      templateVersion: "",
      files: [{ ...m.files[0], sha256: "XYZ", bytes: -1 }],
      bridge: { sha256: "no" },
    };
    const issues = validateKitManifest(bad);
    expect(issues).toContain("templateVersion must be a non-empty string");
    expect(issues).toContain("files[0].sha256 must be 64 lowercase hex characters");
    expect(issues).toContain("files[0].bytes must be a non-negative integer");
    expect(issues).toContain("bridge.sha256 must be 64 lowercase hex characters");
  });

  it("rejects files that are not in the spec or disagree with it", () => {
    const m = manifest();
    const unknown = validateKitManifest({ ...m, files: [{ ...m.files[0], name: "evil.js" }] });
    expect(unknown).toContain('files[0].name "evil.js" is not a kit file');
    const wrongSpec = validateKitManifest({
      ...m,
      files: [{ ...m.files[0], specifiers: ["phaser", "fs"] }],
    });
    expect(wrongSpec).toContain("files[0].specifiers differ from the kit spec");
    const wrongEngine = validateKitManifest({ ...m, files: [{ ...m.files[0], engine: "three" }] });
    expect(wrongEngine).toContain("files[0].engine differs from the kit spec");
    const wrongOpt = validateKitManifest({ ...m, files: [{ ...m.files[0], optional: true }] });
    expect(wrongOpt).toContain("files[0].optional differs from the kit spec");
  });

  it("rejects duplicate file names", () => {
    const m = manifest();
    expect(validateKitManifest({ ...m, files: [m.files[0], m.files[0]] })).toContain(
      'files[1].name "phaser.js" is duplicated',
    );
  });

  it("rejects hostile ce/types keys and bad hashes", () => {
    const m = manifest();
    const issues = validateKitManifest({
      ...m,
      ce: { "../x.ts": H, "ok.ts": "bad" },
      types: { "a\\b.d.ts": H },
    });
    expect(issues).toContain('ce key "../x.ts" is not a safe relative path');
    expect(issues).toContain('ce["ok.ts"] must be 64 lowercase hex characters');
    expect(issues).toContain(
      `types key ${JSON.stringify("a\\b.d.ts")} is not a safe relative path`,
    );
  });

  it("requires a toolchain with an esbuild hash per packaging target", () => {
    const m = manifest();
    const tc = { ...m.toolchain, esbuildSha256: { "win32-x64": H } };
    expect(validateKitManifest({ ...m, toolchain: tc })).toContain(
      "toolchain.esbuildSha256 must have exactly the targets win32-x64, darwin-arm64, darwin-x64, linux-x64",
    );
  });
});
