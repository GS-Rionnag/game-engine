/* The Studio screen (R5): the start screen, then the build in the Burrow on live engine events.

   Start → `window.ce.startBuild` (the picked account; main adds the crew size and critic panel). The host emits the
   build's first events while the start is still being answered, so a feed keeps every event from the click on and
   hands the Burrow its build's whole stream once the reply names it. Every customer decision (round answers, the brief
   approval, crew controls) goes through host-origin IPC; a refusal comes back as plain words on the card that sent it. */
import type {
  AccountsListResponse,
  BriefEdits,
  CrewControlRequest,
  DatasetWorld,
  StudioAnswer,
} from "@ce/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FileContent } from "../burrow/peek/file-diff";
import { type ClaudeStatus, describeClaudeStatus } from "../lib/status";
import { StudioStart } from "../studio/StudioStart";
import { type AccountCheck, type BuildFeed, feedFor, ipcErrorText } from "../studio/studio-model";
import { Burrow, type BurrowStudio } from "./Burrow/Burrow";

/** The one world the studio builds in for now (the World screen reads the same). */
const WORLD_ID = "quillbarrow";

interface Running {
  buildId: string;
  gameId: string;
}

/** Rethrows an IPC rejection as plain words (the cards show `message`). */
function plain<T>(p: Promise<T>): Promise<T> {
  return p.catch((e: unknown) => {
    throw new Error(ipcErrorText(e));
  });
}

export interface StudioProps {
  /** Opens Settings → Accounts (the picker's "Manage accounts…"). */
  onManageAccounts?: () => void;
}

export function Studio({ onManageAccounts = () => {} }: StudioProps) {
  const [claude, setClaude] = useState<ClaudeStatus | null>(null);
  const [statusFailed, setStatusFailed] = useState(false);
  const [list, setList] = useState<AccountsListResponse>({ accounts: [] });
  const [checks, setChecks] = useState<Record<string, AccountCheck>>({});
  const [world, setWorld] = useState<DatasetWorld | undefined>(undefined);
  const [running, setRunning] = useState<Running | null>(null);
  // The app's one feed (never disposed by a mount): see `feedFor` (WO12.R5-bug1).
  const feed = useRef<BuildFeed | null>(null);
  feed.current = feedFor(window.ce);

  useEffect(() => {
    let cancelled = false;
    window.ce
      .getStatus()
      .then((status) => !cancelled && setClaude(describeClaudeStatus(status)))
      .catch(() => !cancelled && setStatusFailed(true));
    window.ce
      .getDataset(WORLD_ID)
      .then((r) => !cancelled && setWorld(r.world))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // The accounts and each enabled one's state; again whenever an account changes (main refreshes usage then).
  const loadAccounts = useCallback(() => {
    window.ce.accounts
      .list()
      .then((r) => {
        setList(r);
        for (const a of r.accounts.filter((x) => x.enabled)) {
          setChecks((c) => (c[a.id] && c[a.id] !== "checking" ? c : { ...c, [a.id]: "checking" }));
          window.ce.accounts.status(a.id).then(
            (s) => setChecks((c) => ({ ...c, [a.id]: s })),
            () => setChecks((c) => ({ ...c, [a.id]: { installed: false, checkedAt: Date.now() } })),
          );
        }
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    loadAccounts();
    return window.ce.usage.onChange(() => loadAccounts());
  }, [loadAccounts]);

  const start = useCallback(async (prompt: string, accountId: string) => {
    feed.current?.capture();
    const r = await plain(window.ce.startBuild({ prompt, worldId: WORLD_ID, accountId }));
    setRunning({ buildId: r.buildId, gameId: r.gameId });
  }, []);

  const events = useMemo(
    () => (running && feed.current ? feed.current.source(running.buildId) : null),
    [running],
  );

  const studio = useMemo<BurrowStudio | null>(() => {
    if (!running) return null;
    const { buildId, gameId } = running;
    const ref = { worldId: WORLD_ID, gameId };
    return {
      ref,
      answerRound: (round: number, answers: StudioAnswer[]) =>
        plain(window.ce.studio.answerRound({ buildId, round, answers })),
      approveBrief: (version: number, edits?: BriefEdits) =>
        plain(
          window.ce.studio.approveBrief({ buildId, version, ...(edits ? { edits } : {}) }),
        ).then(() => {}),
      crew: (op: CrewControlRequest["op"]) => plain(window.ce.studio.crewControl({ buildId, op })),
      readFile: async (path: string, hash: string): Promise<FileContent> => {
        const f = await plain(window.ce.studio.readProjectFile({ ...ref, path, hash }));
        return f.kind === "text"
          ? { kind: "text", text: f.text }
          : { kind: "binary", bytes: f.bytes, mime: f.mime };
      },
      listFiles: () => plain(window.ce.studio.listProjectFiles(ref)),
      stop: () => void window.ce.cancelBuild(buildId).catch(() => {}),
      newBuild: () => setRunning(null),
    };
  }, [running]);

  if (running && events && studio) {
    const send = (text: string, botId?: string) =>
      void window.ce.studio
        .sendMessage({ buildId: running.buildId, text, ...(botId ? { botId } : {}) })
        .catch(() => {});
    return (
      <div data-testid="studio-build" className="h-[calc(100vh-52px)] min-h-0">
        <Burrow
          key={running.buildId}
          events={events}
          {...(world ? { world, worldName: world.world.name } : {})}
          studio={studio}
          onSendMessage={send}
          onPause={() => void studio.crew("pause").catch(() => {})}
          onResume={() => void studio.crew("resume").catch(() => {})}
          // Orders are the Director's to stop or redo: the customer's word goes to it.
          onStop={(orderId) => send(`Please stop order ${orderId}.`)}
          onRedo={(orderId, note) => send(`Please redo order ${orderId}: ${note}`)}
          onPlay={() =>
            document.querySelector<HTMLIFrameElement>("[data-testid=board-game-frame]")?.focus()
          }
        />
      </div>
    );
  }

  return (
    <StudioStart
      worldName={world?.world.name ?? "Your world"}
      accounts={list.accounts}
      {...(list.defaultAccountId !== undefined ? { defaultId: list.defaultAccountId } : {})}
      checks={checks}
      cli={{
        label: statusFailed
          ? "Claude Code status unavailable"
          : (claude?.label ?? "Checking Claude Code..."),
        state: statusFailed || claude?.available === false ? "error" : claude ? "clear" : "standby",
      }}
      onStart={start}
      onManageAccounts={onManageAccounts}
    />
  );
}
