/**
 * The play server's engine side: the port types and pins (port.ts), play sessions (session.ts), the shot store
 * (shots.ts) and the state text (state-text.ts) (Q1); proof, fuzz, evidence verification and the session logs (Q2).
 * R5 re-exports what the desktop host needs from `src/index.ts`.
 */
export * from "./port";
export { type PlaySession, PlaySessionError } from "./session";
