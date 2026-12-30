// The terminal, held from a restore's first question to its end (USE-410).
//
// A restore asks for several keys, one after another, with pauses between
// them. A terminal left to itself shows what is typed or pasted in a pause,
// and gives what is left of a paste to the shell, which runs it as a command
// and saves it in its history. So:
//
//   1. Nothing typed ever shows: echo goes off once, before the first
//      question, and stays off until the end. What arrives while no question
//      is open is dropped.
//   2. The terminal is asked to mark each paste (bracketed paste), so the
//      lines of one paste are one answer. In a terminal that marks none, an
//      answer ends at a line end with nothing after it for QUIET_MS.
//   3. Before the terminal goes back to the shell, input is read and dropped
//      until QUIET_MS pass with none, so the rest of a paste never reaches it.
//   4. Ctrl-C arrives as a character, not as a signal, and settles `stopped`.
//      What that means is the caller's to say.
//
// It writes only what it is given to say. Node's standard library only, and
// nothing here opens a file or starts a program.

/** How long no input must arrive before an answer, or a paste, is taken as over. */
export const QUIET_MS = 100;

/** More than any value a restore asks for: a certificate is at most 64 KB. */
const MOST = 200_000;

const ESC = "\u001b";
const CTRL_C = "\u0003";
const PASTE_STARTS = `${ESC}[200~`;
const PASTE_ENDS = `${ESC}[201~`;
const MARK_PASTES = `${ESC}[?2004h`;
const STOP_MARKING = `${ESC}[?2004l`;
// An arrow or another key that sends several characters: ESC, [ or O, and up
// to one that ends it. The longest a terminal sends is far shorter than this.
const LONGEST_KEY = 32;

export class NotATerminal extends Error {}

/** Whether `text`, which starts with ESC, is a key's whole sequence, the start of one, or neither. */
function keySequence(text) {
  if (text.length === 1) return "start";
  if (text[1] === "O") return text.length === 2 ? "start" : "whole";
  if (text[1] !== "[") return "neither";
  if (text.length === 2) return "start";
  const last = text.at(-1);
  if (last >= "@" && last <= "~") return "whole";
  return text.length < LONGEST_KEY ? "start" : "whole";
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

/**
 * Takes the terminal. Throws NotATerminal unless both its input and its
 * output are one: a question written into a file would never be seen.
 *
 *   ask(question)  shows it, and answers what was typed or pasted, as it came
 *   say(text)      writes a line
 *   stopped        settles when Ctrl-C is pressed, or the terminal is gone
 *   release()      gives the terminal back
 *
 * @param {{ input?: any, output?: any, quietMs?: number }} [options]
 */
export function holdTerminal({ input = process.stdin, output = process.stdout, quietMs = QUIET_MS } = {}) {
  if (!input.isTTY || !output.isTTY) throw new NotATerminal();

  /** @type {((answer: string) => void) | null} the open question's */
  let answered = null;
  let answer = "";
  // The last thing that came was a line end, outside a paste.
  let ended = false;
  let inPaste = false;
  // A paste that began while no question was open is dropped to its end.
  let dropPaste = false;
  let sequence = "";
  let heard = performance.now();
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  let gone = false;
  let isStopped = false;
  /** @type {() => void} */
  let stop = () => {};
  const stopped = /** @type {Promise<void>} */ (
    new Promise((resolve) => {
      stop = () => {
        isStopped = true;
        answered = null;
        answer = "";
        clearTimeout(timer);
        resolve();
      };
    })
  );

  const add = (text) => {
    if (answer.length < MOST) answer += text;
  };

  const take = (ch) => {
    if (ch === CTRL_C) {
      sequence = "";
      stop();
      return;
    }
    if (sequence !== "" || ch === ESC) {
      sequence += ch;
      const kind = keySequence(sequence);
      if (kind === "start") return;
      const whole = sequence;
      sequence = "";
      if (kind === "whole") {
        if (whole === PASTE_STARTS) {
          inPaste = true;
          dropPaste = answered === null;
        } else if (whole === PASTE_ENDS) {
          inPaste = false;
          dropPaste = false;
        }
        return;
      }
      // The Escape key, then a character of its own.
    }
    if (answered === null || dropPaste) return;
    if (ch === "\r" || ch === "\n") {
      add(ch);
      ended = !inPaste;
      return;
    }
    if (!inPaste && (ch === "\u007f" || ch === "\b")) {
      answer = [...answer].slice(0, -1).join("");
      ended = false;
      return;
    }
    // Any other control character but a tab is a key with no meaning here.
    if (ch < " " && ch !== "\t") return;
    add(ch);
    ended = false;
  };

  // An answer is over when a line end is followed by quiet. A timer can fire
  // before input that is already waiting is read, so that is read first.
  const finish = async () => {
    const before = heard;
    await nextTurn();
    if (heard !== before || answered === null || !ended) return;
    const resolve = answered;
    const text = answer;
    answered = null;
    answer = "";
    ended = false;
    output.write("\n");
    resolve(text);
  };

  const onData = (chunk) => {
    heard = performance.now();
    clearTimeout(timer);
    for (const ch of String(chunk)) take(ch);
    if (answered !== null && ended) timer = setTimeout(finish, quietMs);
  };
  const onEnd = () => {
    gone = true;
    stop();
  };

  /** Waits until no input has come for `quietMs`, all of it from now. */
  const quiet = async () => {
    heard = performance.now();
    for (;;) {
      const left = quietMs - (performance.now() - heard);
      if (gone || left <= 0) return;
      await pause(left);
      await nextTurn();
    }
  };

  input.setRawMode(true);
  input.setEncoding("utf8");
  input.on("data", onData);
  input.on("end", onEnd);
  input.on("error", onEnd);
  input.resume();
  output.write(MARK_PASTES);

  return {
    stopped,
    /** @param {string} question @returns {Promise<string>} */
    async ask(question) {
      // What came before the question shows is no answer to it.
      await quiet();
      if (isStopped) return new Promise(() => {});
      output.write(question);
      return new Promise((resolve) => {
        answer = "";
        ended = false;
        answered = resolve;
      });
    },
    /** @param {string} text */
    say(text) {
      output.write(`${text}\n`);
    },
    async release() {
      answered = null;
      clearTimeout(timer);
      await quiet();
      input.off("data", onData);
      input.off("end", onEnd);
      // A terminal that is gone can say so more than once.
      if (gone) return;
      input.off("error", onEnd);
      output.write(STOP_MARKING);
      input.setRawMode(false);
      input.pause();
    },
  };
}
