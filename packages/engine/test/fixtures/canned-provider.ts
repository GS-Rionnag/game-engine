import type {
  AgentProvider,
  AgentRunRequest,
  AgentRunResult,
  DesignerOutput,
  EngineEvent,
  WriterOutput,
} from "@ce/contracts";


export type Behavior = (req: AgentRunRequest<unknown>) => Promise<unknown>;

/** In-memory provider: `behavior` stands in for the model; every request is recorded. */
export class FakeProvider implements AgentProvider {
  readonly id = "claude" as const;
  readonly requests: AgentRunRequest<unknown>[] = [];
  constructor(
    private readonly behavior: Behavior,
    private readonly costUsd?: number,
  ) {}
  async detect() {
    return { installed: true };
  }
  async run<T>(req: AgentRunRequest<T>): Promise<AgentRunResult<T>> {
    this.requests.push(req as AgentRunRequest<unknown>);
    const output = (await this.behavior(req as AgentRunRequest<unknown>)) as T;
    return { output, durationMs: 1, ...(this.costUsd !== undefined && { costUsd: this.costUsd }) };
  }
  /** Prompts sent to one stage, in order. */
  promptsFor(stage: string): string[] {
    return this.requests.filter((r) => r.stage === stage).map((r) => r.prompt);
  }
}

export interface Canned {
  director?: typeof director;
  designs?: DesignerOutput[];
  writings?: WriterOutput[];
}

/**

 * the answer to each successive call of that stage (the last one repeats).
 */
export function canned(over: Canned = {}): Behavior {
  const calls: Record<string, number> = {};
  const nth = <T>(stage: string, answers: T[]): T => {
    const i = calls[stage] ?? 0;
    calls[stage] = i + 1;
    return answers[Math.min(i, answers.length - 1)] as T;
  };
  return async (req) => {
    switch (req.stage) {
      case "director":
        return over.director ?? director;
      case "lorekeeper":
        return selection;
      case "designer":
        return nth("designer", over.designs ?? [design()]);
      case "writer":
        return nth("writer", over.writings ?? [writing()]);
      default:
        throw new Error(`unexpected stage ${req.stage}`);
    }
  };
}

export const types = (events: EngineEvent[]) => events.map((e) => e.type);
