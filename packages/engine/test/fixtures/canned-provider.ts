import type {
  AgentProvider,
  AgentRunRequest,
  AgentRunResult,
  EngineEvent,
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

export const types = (events: EngineEvent[]) => events.map((e) => e.type);
