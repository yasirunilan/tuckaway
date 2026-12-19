import { z } from "zod";

// zod checks once, as the first object schema is built, whether `eval` works,
// by calling `new Function("")`. The page's policy refuses it, and Chrome
// listed the refusal as an issue on every page (USE-167). Next.js runs this
// file in the browser before any other module of the app, so with `jitless`
// set here no schema is built before it, the check never runs, and zod uses
// the parser it fell back to anyway. Synchronous and at the top level, with
// nothing else here: only that is sure to finish before the page hydrates.
// The server, where no policy applies, keeps zod's faster parser (decision 170).
z.config({ jitless: true });
