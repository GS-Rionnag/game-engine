import { afterEach, describe, expect, it, vi } from "vitest";

/** Forge's `preMake` is what keeps a test kit from shipping: only the real pinned kit may be made. */
async function preMakeFor(flavor: string | undefined) {
  vi.resetModules();
  if (flavor === undefined) vi.stubEnv("CE_KIT_FLAVOR", "");
  else vi.stubEnv("CE_KIT_FLAVOR", flavor);
  const { default: config } = await import("../forge.config");
  const preMake = config.hooks?.preMake;
  if (!preMake) throw new Error("forge.config has no preMake hook");
  return preMake;
}

describe("forge preMake", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each(["canvas", "fixture"])(
    "refuses the %s kit before looking at the package",
    async (flavor) => {
      const preMake = await preMakeFor(flavor);
      await expect(preMake({ packagerConfig: {} } as never)).rejects.toThrow(
        `make never ships the ${flavor} kit`,
      );
    },
  );
});
