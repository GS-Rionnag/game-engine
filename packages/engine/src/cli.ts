#!/usr/bin/env node
import { parseArgs } from "node:util";
import { ProviderError } from "@ce/contracts";
import { runBuild } from "./pipeline/run-build";
import { ClaudeProvider } from "./providers/claude/adapter";

const USAGE = 'Usage: ce-engine make --prompt "<text>"';

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { prompt: { type: "string", short: "p" } },
  });
  if (positionals[0] !== "make" || !values.prompt?.trim()) {
    console.error(USAGE);
    return 1;
  }

  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  process.once("SIGTERM", () => controller.abort());

  try {
    await runBuild({
      prompt: values.prompt,
      provider: new ClaudeProvider(),
      signal: controller.signal,
      onEvent: (e) => console.log(JSON.stringify(e)),
    });
    return 0;
  } catch (e) {
    // runBuild has already emitted stage.failed / build.failed; stderr is only for humans.
    console.error(e instanceof ProviderError ? `${e.kind}: ${e.message}` : String(e));
    return 1;
  }
}

process.exitCode = await main(process.argv.slice(2));
