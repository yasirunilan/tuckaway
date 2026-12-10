import { setMadeUpMainKey, setMainKey } from "./content-key-env";

// Every test file runs with a made-up content main key (USE-134), made here
// for this run with the owner's own script and never written anywhere: the
// id k0, which production refuses. Any key already in the shell is replaced,
// so no test ever uses a real one, and VERCEL_ENV is cleared, so a shell set
// for production cannot make every save fail. A test that needs the key wrong
// or missing changes it through ./content-key-env.ts and puts it back.
setMainKey({});
setMadeUpMainKey();
