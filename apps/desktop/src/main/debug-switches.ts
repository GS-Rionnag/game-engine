const FORBIDDEN = /^--(remote-debugging-(port|pipe)|inspect(-brk|-wait|-port|-publish-uid)?)(=|$)/;

/** First argument that would expose a debugger, or undefined. Pure so it can be unit-tested. */
export function findForbiddenDebugSwitch(argv: readonly string[]): string | undefined {
  return argv.find((arg) => FORBIDDEN.test(arg));
}
