import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { holdTerminal, NotATerminal, QUIET_MS } from "./held-terminal.mjs";

// The terminal a restore asks its questions on (USE-410): first against a
// keyboard and a screen made up here, then in a real terminal, which Python's
// pty module gives. Every key is made at random for its test.

const ESC = "\u001b";
const CTRL_C = "\u0003";
const PASTED = (text: string) => `${ESC}[200~${text}${ESC}[201~`;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class Keyboard extends EventEmitter {
  isTTY = true;
  readonly raw: boolean[] = [];
  paused = false;
  setRawMode(on: boolean) {
    this.raw.push(on);
  }
  resume() {}
  pause() {
    this.paused = true;
  }
  setEncoding() {}
  type(text: string) {
    this.emit("data", text);
  }
}

function held({ quietMs = 20 } = {}) {
  const input = new Keyboard();
  const screen: string[] = [];
  const output = {
    isTTY: true,
    write: (text: string) => {
      screen.push(text);
      return true;
    },
  };
  const terminal = holdTerminal({ input, output, quietMs });
  /** Asks, and types each of `parts` in turn once the question shows. */
  const answer = async (...parts: string[]) => {
    const question = `Question ${screen.length}? `;
    const asked = terminal.ask(question);
    while (!screen.includes(question)) await pause(1);
    for (const part of parts) input.type(part);
    return asked;
  };
  return { input, screen, terminal, answer };
}

describe("a held terminal", () => {
  it("needs both its input and its output to be a terminal", () => {
    const input = new Keyboard();
    const output = { isTTY: false, write: () => true };

    expect(() => holdTerminal({ input, output })).toThrow(NotATerminal);
    input.isTTY = false;
    expect(() => holdTerminal({ input, output: { ...output, isTTY: true } })).toThrow(NotATerminal);
    // It took neither.
    expect(input.raw).toEqual([]);
  });

  it("turns echo off once, asks for pastes to be marked, and undoes both only at the end", async () => {
    const { input, screen, terminal, answer } = held();

    expect(await answer("one\r")).toBe("one\r");
    expect(await answer("two\r")).toBe("two\r");
    expect(input.raw).toEqual([true]);
    await terminal.release();

    expect(input.raw).toEqual([true, false]);
    expect(input.paused).toBe(true);
    expect(screen[0]).toBe(`${ESC}[?2004h`);
    expect(screen.at(-1)).toBe(`${ESC}[?2004l`);
    // Its questions, and one line end for each answer: nothing typed.
    expect(screen.join("")).not.toMatch(/one|two/);
  });

  it("takes Backspace, and no notice of the arrows, Escape or other keys that write nothing", async () => {
    const { answer } = held();

    expect(await answer("kex\u007fy\b", "y", `${ESC}[D${ESC}OA${ESC}[1;5C`, "\u0004\u001a", " ok", "\r")).toBe("key ok\r");
    expect(await answer(ESC, "a", "\r")).toBe("a\r");
    // Backspace takes a whole character, and stops at the start.
    expect(await answer("a\u{1f600}\u007f\u007f\u007f\u007fb\r")).toBe("b\r");
  });

  it("keeps the lines of a marked paste in one answer, which only Return ends", async () => {
    const { answer, input, terminal, screen } = held();

    expect(await answer(PASTED("first\nsecond\n"), "\r")).toBe("first\nsecond\n\r");
    // Its marks may come in pieces.
    expect(await answer(`${ESC}[20`, "0~first\r", `second${ESC}`, "[201~\r")).toBe("first\rsecond\r");

    let answered = false;
    const asked = terminal.ask("Last? ").then((text) => {
      answered = true;
      return text;
    });
    while (!screen.includes("Last? ")) await pause(1);
    input.type(PASTED("a paste with a line end\n"));
    await pause(100);
    expect(answered).toBe(false);
    input.type("\r");
    expect(await asked).toBe("a paste with a line end\n\r");
  });

  it("keeps the lines of a paste that isn't marked in one answer, and ends it after quiet", async () => {
    const { answer } = held();

    expect(await answer("first\r", "second\r", "third\r")).toBe("first\rsecond\rthird\r");
  });

  it("drops what comes while no question is open, and a paste that began then, to its end", async () => {
    const { answer, input } = held();

    input.type("early\r");
    input.type(`${ESC}[200~dropped`);
    const asked = answer("still dropped\r", `${ESC}[201~`, "kept\r");
    expect(await asked).toBe("kept\r");
    input.type("yes\r");
    expect(await answer("next\r")).toBe("next\r");
  });

  it("takes nothing that is read before the question shows", async () => {
    const { input, screen, terminal } = held();

    const asked = terminal.ask("Question? ");
    // Typed while the tool was busy, and read only now.
    input.type("yes\r");
    while (!screen.includes("Question? ")) await pause(1);
    input.type("no\r");
    expect(await asked).toBe("no\r");
  });

  it("stops at Ctrl-C with a question open, with none, in a paste and after half a key's characters", async () => {
    for (const typed of [[CTRL_C], ["half", CTRL_C], [`${ESC}[200~half`, CTRL_C], [`${ESC}[`, CTRL_C]]) {
      const { terminal, input, screen } = held();
      let answered = false;
      void terminal.ask("Question? ").then(() => (answered = true));
      while (!screen.includes("Question? ")) await pause(1);
      for (const part of typed) input.type(part);
      input.type("more\r");
      await terminal.stopped;
      await pause(50);
      expect(answered).toBe(false);
    }
    const { terminal, input } = held();
    input.type(CTRL_C);
    await terminal.stopped;
  });

  it("stops when the terminal is gone, and writes no more to it", async () => {
    const { terminal, input, screen } = held();
    input.emit("end");
    await terminal.stopped;
    const before = screen.length;
    await terminal.release();
    expect(screen).toHaveLength(before);
    // A second word that it is gone is no error of the tool's.
    input.emit("error", new Error("EIO"));
  });

  it("gives the terminal back only after quiet, so the rest of a paste is read first", async () => {
    const { terminal, input } = held({ quietMs: 40 });
    const released = terminal.release();
    for (let piece = 0; piece < 6; piece++) {
      await pause(20);
      expect(input.raw).toEqual([true]);
      input.type("the rest of a paste\r");
    }
    await released;
    expect(input.raw).toEqual([true, false]);
  });
});

// Runs a command in a terminal of its own, and types into it: each step waits
// for a text on the screen, then types, or looks for texts in the list of
// every program with its environment, as `ps` shows it. The steps come on
// standard input, since they hold the keys. It answers the screen, and which
// of the texts the list had: never the list, which holds the secrets of
// whatever else runs on this computer.
const IN_A_TERMINAL = `
import json, os, pty, select, signal, subprocess, sys, time
seconds, command, steps = float(sys.argv[1]), sys.argv[2:], json.loads(sys.stdin.read())
deadline = time.time() + seconds
pid, fd = pty.fork()
if pid == 0:
    os.execvp(command[0], command)
out, seen, listed, status = b"", 0, [], None
def read(wait):
    global out
    if select.select([fd], [], [], wait)[0]:
        try:
            out += os.read(fd, 65536)
        except OSError:
            time.sleep(0.02)
while status is None:
    if time.time() > deadline:
        os.kill(pid, signal.SIGKILL)
    if steps and steps[0]["after"].encode() in out[seen:]:
        step = steps.pop(0)
        seen = out.index(step["after"].encode(), seen) + len(step["after"].encode())
        if "listed" in step:
            programs = subprocess.run(["ps", "-axww", "-E"] if sys.platform == "darwin" else ["ps", "axwwe"], stdout=subprocess.PIPE).stdout.decode("utf8", "replace")
            listed += [text in programs for text in step["listed"]]
        if "type" in step:
            os.write(fd, step["type"].encode())
        continue
    read(0.05)
    ended, code = os.waitpid(pid, os.WNOHANG)
    if ended:
        status = code
for _ in range(5):
    read(0)
print(json.dumps({"screen": out.decode("utf8", "replace").replace("\\r\\n", "\\n"), "listed": listed, "left": len(steps), "status": os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else status}))
`;

type Step = { after: string; type?: string; listed?: string[] };

// Each starts python, bash and Node, so a busy computer gets more than the usual 5 seconds.
describe("in a real terminal", { timeout: 30_000 }, () => {
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  const madeUpKey = () => `made-up-${randomBytes(24).toString("hex")}`;
  /** Every 8 characters in a row of the key's own, past the words it starts with. */
  const pieces = (key: string, from = "made-up-".length) => Array.from({ length: key.length - from - 7 }, (_, at) => key.slice(from + at, from + at + 8));
  const expectUnseen = (screen: string, key: string, from?: number) => expect(pieces(key, from).filter((piece) => screen.includes(piece))).toEqual([]);

  /**
   * `tool` in a terminal, and after it what a shell would find: whether what is
   * typed shows again, and any input the tool left behind.
   */
  function run(tool: string[], steps: Step[]) {
    const folder = mkdtempSync(path.join(tmpdir(), "tuckaway-terminal-"));
    folders.push(folder);
    const line = `"$@"; echo "exit $?"; stty -a | tr ' ;' '\\n\\n' | grep -x -e echo -e -echo; IFS= read -r -t 1 rest; echo "left: [$rest]"`;
    const ran = spawnSync("python3", ["-I", "-c", IN_A_TERMINAL, "20", "bash", "--noprofile", "--norc", "-c", line, "tool", ...tool], {
      encoding: "utf8",
      input: JSON.stringify(steps),
      cwd: folder,
      env: { PATH: process.env.PATH ?? "", HOME: folder, TERM: "xterm-256color", NODE_ENV: "test" },
    });
    // Without python3 the test fails here; it never skips.
    expect(ran.error).toBeUndefined();
    expect(ran.stderr).toBe("");
    const answer = JSON.parse(ran.stdout) as { screen: string; listed: boolean[]; left: number };
    expect(answer.left).toBe(0);
    return answer;
  }

  /** A tool that is busy, asks two questions, and says only how long each answer was. */
  function asker() {
    const folder = mkdtempSync(path.join(tmpdir(), "tuckaway-terminal-"));
    folders.push(folder);
    const file = path.join(folder, "asker.mjs");
    writeFileSync(
      file,
      [
        `import { holdTerminal } from ${JSON.stringify(pathToFileURL(path.join(process.cwd(), "scripts", "held-terminal.mjs")).href)};`,
        "const terminal = holdTerminal();",
        "const work = async () => {",
        '  terminal.say("busy");',
        "  await new Promise((resolve) => setTimeout(resolve, 500));",
        "  for (const name of ['First', 'Second']) {",
        "    const answer = await terminal.ask(`${name}? `);",
        "    terminal.say(`${name}: ${answer.trim().length} characters, ${answer.trim().split(/[\\r\\n]+/).length} lines`);",
        "  }",
        "};",
        "await Promise.race([work(), terminal.stopped.then(() => terminal.say('Stopped.'))]);",
        "await terminal.release();",
        "process.exit();",
      ].join("\n"),
    );
    return [process.execPath, file];
  }

  it("never shows a key, pasted while it is busy or at a question, and leaves echo on and nothing for the shell", () => {
    const [busy, first, second] = [madeUpKey(), madeUpKey(), madeUpKey()];

    // The tool's own name is there, so a key in its arguments or environment would be too.
    const { screen, listed } = run(asker(), [
      { after: "busy", type: `${busy}\r${busy}\r` },
      { after: "First? ", type: `${first}\r` },
      { after: "First: ", listed: ["asker.mjs", ...pieces(busy), ...pieces(first)] },
      { after: "Second? ", type: `${PASTED(`${second}\r${second}`)}\r` },
    ]);

    expect(screen).toContain(`First: ${first.length} characters, 1 lines`);
    expect(screen).toContain(`Second: ${second.length * 2 + 1} characters, 2 lines`);
    expect(screen).toMatch(/exit 0\necho\nleft: \[\]\n$/);
    for (const key of [busy, first, second]) expectUnseen(screen, key);
    expect(listed.map((found, at) => (found ? at : -1)).filter((at) => at >= 0)).toEqual([0]);
  });

  it("at Ctrl-C in the middle of a paste, reads the rest of it before the shell can", () => {
    const key = madeUpKey();

    const { screen } = run(asker(), [{ after: "First? ", type: `${ESC}[200~${key}\r${CTRL_C}${key}\r${key}\r` }]);

    expect(screen).toContain("Stopped.");
    expect(screen).toMatch(/exit 0\necho\nleft: \[\]\n$/);
    expectUnseen(screen, key);
  });

  it("takes three lines at once unmarked, and 6,000 characters marked, as one answer each", () => {
    const [first, second] = [madeUpKey(), "ab".repeat(3000)];

    const { screen } = run(asker(), [
      { after: "First? ", type: `${first}\r${first}\r${first}\r` },
      { after: "Second? ", type: `${PASTED(second)}\r` },
    ]);

    expect(screen).toContain(`First: ${first.length * 3 + 2} characters, 3 lines`);
    expect(screen).toContain("Second: 6000 characters, 1 lines");
    expectUnseen(screen, first);
  });

  it("asks a restore's first question, refuses a key there without showing it, and stops at Ctrl-C with nothing loaded", () => {
    const key = `AGE-SECRET-KEY-1${randomBytes(29).toString("hex").toUpperCase()}`;
    const tool = [process.execPath, path.join(process.cwd(), "scripts", "restore-questions.mjs")];

    const start = "AGE-SECRET-KEY-1".length;
    const { screen, listed } = run(tool, [
      { after: "Return: ", type: `${key}\r` },
      { after: "This question wants the new project's Session pooler address", listed: ["restore-questions.mjs", ...pieces(key, start)] },
      { after: "Return: ", type: `${key}${CTRL_C}` },
    ]);

    expect(screen).toContain("That is the age key, which opens the backups.");
    expect(screen).toContain("Stopped. Nothing was loaded.");
    expect(screen).toMatch(/exit 1\necho\nleft: \[\]\n$/);
    expectUnseen(screen, key, start);
    expect(listed.map((found, at) => (found ? at : -1)).filter((at) => at >= 0)).toEqual([0]);
  });
});

describe("what it can do", () => {
  it("writes no file and starts no program: it imports nothing", () => {
    const source = readFileSync(path.join(process.cwd(), "scripts", "held-terminal.mjs"), "utf8");

    expect(source).not.toMatch(/^import\s|\bimport\(|\brequire\(|writeFile|child_process/m);
    expect(QUIET_MS).toBe(100);
  });
});
