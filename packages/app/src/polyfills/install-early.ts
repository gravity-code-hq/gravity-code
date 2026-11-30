// Side-effect module imported first by index.ts. Babel hoists imports above
// statements, so a call written in index.ts would run only after every imported
// module had evaluated. Zod schemas read the JIT setting when they are
// constructed, so it has to be set here, before any schema module loads.
import { configureZodJit } from "./zod-jit";

configureZodJit();
