import { z } from "zod";

// Zod 4 probes `new Function("")` while constructing object schemas to enable its JIT parser.
// Under a CSP without 'unsafe-eval' the probe fails and is reported as a CSP violation, so pages
// with such a CSP import this module before anything that builds a schema (e.g. @ce/contracts).
z.config({ jitless: true });
