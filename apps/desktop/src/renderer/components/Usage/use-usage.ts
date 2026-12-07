import type { UsageRefreshRequest, UsageSnapshot } from "@ce/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CeApi } from "../../../shared/ce-api";

type UsageApi = CeApi["usage"];

/**
 * Subscribes first, then asks for the cached snapshot, so a push that lands while `get` is in flight is never
 * missed. Whichever snapshot is newer (by `generatedAt`) wins; a late `get` answer never overwrites a fresher push.
 * Returns the unsubscribe. No polling: main pushes changes and throttles refreshes itself.
 */
export function connectUsage(api: UsageApi, onSnapshot: (s: UsageSnapshot) => void): () => void {
  let latest = -1;
  let live = true;
  const take = (s: UsageSnapshot) => {
    if (!live || s.generatedAt < latest) return;
    latest = s.generatedAt;
    onSnapshot(s);
  };
  const off = api.onChange(take);
  api.get().then(take, () => {
    // Nothing to show yet; the next push fills in.
  });
  return () => {
    live = false;
    off();
  };
}

export interface UsageState {
  snapshot: UsageSnapshot | null;
  refreshing: boolean;
  refresh: (request?: UsageRefreshRequest) => void;
  /** Asks for the cached snapshot again; main then refreshes anything older than its 60 s floor (via `onChange`). */
  reload: () => void;
}

/**
 * The usage meter's data: the latest snapshot, a refresh that main throttles (30 s per account), and a reload for
 * when the popover opens.
 */
export function useUsage(api: UsageApi): UsageState {
  const [snapshot, setSnapshot] = useState<UsageSnapshot | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const mounted = useRef(true);

  const accept = useCallback((s: UsageSnapshot) => {
    setSnapshot((prev) => (prev && prev.generatedAt > s.generatedAt ? prev : s));
  }, []);

  useEffect(() => {
    mounted.current = true;
    const off = connectUsage(api, accept);
    return () => {
      mounted.current = false;
      off();
    };
  }, [api, accept]);

  const inFlight = useRef(false);
  const refresh = useCallback(
    (request?: UsageRefreshRequest) => {
      if (inFlight.current) return;
      inFlight.current = true;
      setRefreshing(true);
      api
        .refresh(request)
        .then(
          (s) => {
            if (mounted.current) accept(s);
          },
          () => {
            // Main keeps the last good numbers and marks failures in the snapshot.
          },
        )
        .finally(() => {
          inFlight.current = false;
          if (mounted.current) setRefreshing(false);
        });
    },
    [api, accept],
  );

  const reload = useCallback(() => {
    api.get().then(
      (s) => {
        if (mounted.current) accept(s);
      },
      () => {
        // The cached numbers stay; the next push fills in.
      },
    );
  }, [api, accept]);

  return { snapshot, refreshing, refresh, reload };
}
