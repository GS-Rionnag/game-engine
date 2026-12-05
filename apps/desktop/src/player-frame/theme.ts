/** Only theme variables may be set from a parent message: `--ce-*` / `--w-*` with plain colour or shadow values. */
const NAME = /^--(?:ce|w)-[a-z0-9-]{1,40}$/;
const VALUE = /^[#a-z0-9 .,()%/-]{1,120}$/i;
const FORBIDDEN_VALUE = /url\(|expression|;|\{|\}/i;

export function acceptThemeTokens(
  tokens: Readonly<Record<string, string>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(tokens)) {
    if (NAME.test(name) && VALUE.test(value) && !FORBIDDEN_VALUE.test(value)) out[name] = value;
  }
  return out;
}
