import { UsageIpcChannels, type UsageSnapshot } from "@ce/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  REFRESH_FLOOR_MS,
  registerUsageIpc,
  sendUsageChanged,
  type UsageIpcService,
} from "../src/main/usage-ipc";

const snapshot: UsageSnapshot = {
  providers: [
    {
      provider: "claude",
      accounts: [
        {
          provider: "claude",
          accountId: "work",
          label: "Work",
          checkedAt: 1,
          windows: [
            {
              id: "five_hour",
              kind: "session",
              label: "Session",
              usedPercent: 12,
              windowMins: 300,
            },
          ],
        },
      ],
    },
  ],
  generatedAt: 2,
};

function setup(over: Partial<UsageIpcService> = {}) {
  let t = 1_000;
  const service: UsageIpcService = {
    snapshot: vi.fn(() => snapshot),
    refresh: vi.fn(async () => snapshot),
    ensureFresh: vi.fn(async () => snapshot),
    ...over,
  };
  const handlers = new Map<string, (payload: unknown) => unknown>();
  registerUsageIpc({
    handle: (channel, handler) => handlers.set(channel, handler),
    service,
    now: () => t,
  });
  const call = async (channel: string, payload?: unknown) => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error("no handler");
    return handler(payload);
  };
  return {
    service,
    call,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

describe("ce:usage:get", () => {
  it("returns the cached snapshot and asks for a refresh of what is stale, without waiting", async () => {
    const { call, service } = setup({
      ensureFresh: vi.fn(() => new Promise<UsageSnapshot>(() => undefined)),
    });
    await expect(call(UsageIpcChannels.get)).resolves.toEqual(snapshot);
    expect(service.ensureFresh).toHaveBeenCalledWith();
  });

  it("does not fail when the refresh does", async () => {
    const { call } = setup({
      ensureFresh: vi.fn(async () => Promise.reject(new Error("C:\\secret"))),
    });
    await expect(call(UsageIpcChannels.get)).resolves.toEqual(snapshot);
  });

  it("rejects an argument", async () => {
    const { call, service } = setup();
    await expect(call(UsageIpcChannels.get, { provider: "claude" })).rejects.toThrow(
      "Invalid request",
    );
    expect(service.ensureFresh).not.toHaveBeenCalled();
  });

  it("never returns a snapshot that fails its schema, or says why", async () => {
    const bad = { providers: [], generatedAt: -1, env: "sk-SECRET" } as unknown as UsageSnapshot;
    const { call } = setup({ snapshot: () => bad });
    const error = await call(UsageIpcChannels.get).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("Unexpected response from the usage service");
  });
});

describe("ce:usage:refresh", () => {
  it("refreshes everything for an empty request, with or without a payload", async () => {
    const { call, service, advance } = setup();
    await expect(call(UsageIpcChannels.refresh)).resolves.toEqual(snapshot);
    expect(service.refresh).toHaveBeenLastCalledWith({});
    advance(REFRESH_FLOOR_MS);
    await call(UsageIpcChannels.refresh, {});
    expect(service.refresh).toHaveBeenCalledTimes(2);
  });

  it("rejects bad input without probing", async () => {
    const { call, service } = setup();
    for (const payload of [
      { provider: "gemini" },
      { accountId: "Not An Id!" },
      { extra: 1 },
      "claude",
      [],
    ]) {
      await expect(call(UsageIpcChannels.refresh, payload)).rejects.toThrow("Invalid request");
    }
    expect(service.refresh).not.toHaveBeenCalled();
  });

  it("answers a repeat inside the floor from the cache, then probes again after it", async () => {
    const { call, service, advance } = setup();
    await call(UsageIpcChannels.refresh, { accountId: "work" });
    advance(REFRESH_FLOOR_MS - 1);
    await expect(call(UsageIpcChannels.refresh, { accountId: "work" })).resolves.toEqual(snapshot);
    expect(service.refresh).toHaveBeenCalledTimes(1);
    advance(1);
    await call(UsageIpcChannels.refresh, { accountId: "work" });
    expect(service.refresh).toHaveBeenCalledTimes(2);
  });

  it("lets a different account through, and covers narrower requests after a wider one", async () => {
    const { call, service } = setup();
    await call(UsageIpcChannels.refresh, { accountId: "work" });
    await call(UsageIpcChannels.refresh, { accountId: "bot" });
    expect(service.refresh).toHaveBeenCalledTimes(2);
    await call(UsageIpcChannels.refresh, {});
    expect(service.refresh).toHaveBeenCalledTimes(3);
    // Everything was just refreshed: nothing narrower needs another probe.
    await call(UsageIpcChannels.refresh, { provider: "codex" });
    await call(UsageIpcChannels.refresh, { accountId: "work" });
    expect(service.refresh).toHaveBeenCalledTimes(3);
  });

  it("does not let a narrow refresh cover a wider one", async () => {
    const { call, service } = setup();
    await call(UsageIpcChannels.refresh, { provider: "claude" });
    await call(UsageIpcChannels.refresh, {});
    expect(service.refresh).toHaveBeenCalledTimes(2);
  });

  it("returns only a validated snapshot", async () => {
    const bad = { providers: "x", generatedAt: 1 } as unknown as UsageSnapshot;
    const { call } = setup({ refresh: vi.fn(async () => bad) });
    await expect(call(UsageIpcChannels.refresh, {})).rejects.toThrow(
      "Unexpected response from the usage service",
    );
  });
});

describe("sendUsageChanged", () => {
  const window = (over: { isDestroyed?: () => boolean; send?: () => void } = {}) => {
    const send = vi.fn(over.send);
    return { send, w: { isDestroyed: over.isDestroyed ?? (() => false), webContents: { send } } };
  };

  it("sends a valid snapshot on the changed channel", () => {
    const { send, w } = window();
    sendUsageChanged(() => w, snapshot);
    expect(send).toHaveBeenCalledWith(UsageIpcChannels.changed, snapshot);
  });

  it("does not send an invalid snapshot, and logs a fixed line", () => {
    const { send, w } = window();
    const log = vi.fn();
    sendUsageChanged(() => w, { providers: [], generatedAt: -1 } as UsageSnapshot, log);
    expect(send).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith("usage: a snapshot failed validation and was not sent");
  });

  it("does nothing without a window, with a destroyed one, or when the send throws", () => {
    expect(() => sendUsageChanged(() => null, snapshot)).not.toThrow();
    const gone = window({ isDestroyed: () => true });
    sendUsageChanged(() => gone.w, snapshot);
    expect(gone.send).not.toHaveBeenCalled();
    const throwing = window({
      send: () => {
        throw new Error("Object has been destroyed");
      },
    });
    expect(() => sendUsageChanged(() => throwing.w, snapshot)).not.toThrow();
  });
});
