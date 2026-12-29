import { describe, expect, it } from "vitest";

import { extractPage } from "./extract";

const LIMITS = { maxTextChars: 200_000, maxTitleChars: 500, maxDescriptionChars: 1000, maxParseNodes: 100_000, maxParseMs: 2000 };
const html = (page: string, limits = LIMITS) => extractPage("html", page, limits);

describe("extractPage, title and description", () => {
  const head = (tags: string) => `<html><head>${tags}</head><body><h1>From heading</h1><p>Body</p></body></html>`;

  it("prefers og:title, then <title>, then twitter:title, then the first <h1>", async () => {
    const og = '<meta property="og:title" content="From og">';
    const title = "<title>From title</title>";
    const twitter = '<meta name="twitter:title" content="From twitter">';
    expect((await html(head(twitter + title + og))).title).toBe("From og");
    expect((await html(head(twitter + title))).title).toBe("From title");
    expect((await html(head(twitter))).title).toBe("From twitter");
    expect((await html(head(""))).title).toBe("From heading");
    expect((await html("<p>No title anywhere</p>")).title).toBeNull();
  });

  it("skips an empty candidate", async () => {
    expect((await html(head('<meta property="og:title" content="  "><title> </title>'))).title).toBe("From heading");
  });

  it("prefers og:description, then the description tag, then twitter:description", async () => {
    const og = '<meta property="og:description" content="From og">';
    const plain = '<meta name="description" content="From meta">';
    const twitter = '<meta name="twitter:description" content="From twitter">';
    expect((await html(head(twitter + plain + og))).description).toBe("From og");
    expect((await html(head(twitter + plain))).description).toBe("From meta");
    expect((await html(head(twitter))).description).toBe("From twitter");
    expect((await html(head(""))).description).toBeNull();
  });

  it("decodes entities and puts the title on one line", async () => {
    const result = (await html("<title>Tom &amp; Jerry &lt;3\n   &#x2014; caf&eacute;</title><p>Fish &amp; chips&nbsp;&copy;</p>"));
    expect(result.title).toBe("Tom & Jerry <3 — café");
    expect(result.text).toBe("Fish & chips ©");
  });

  it("returns text only, with no markup, attributes or addresses from the page", async () => {
    const result = (await html(
      '<head><meta property="og:image" content="https://img.example/secret.png"></head>' +
        '<body><p>See <a href="https://link.example/x" title="tip">this <b>bold</b> link</a><img src="https://img.example/a.png" alt="alt"></p></body>',
    ));
    expect(result.text).toBe("See this bold link");
    expect(JSON.stringify(result)).not.toMatch(/example|href|<|tip|alt/);
  });
});

describe("extractPage, text", () => {
  it("leaves out script, style, hidden and page-furniture text", async () => {
    const result = (await html(`
      <body>
        <nav>NAV</nav><header>HEADER</header><aside>ASIDE</aside>
        <script>SCRIPT()</script><style>.STYLE{}</style><noscript>NOSCRIPT</noscript>
        <template>TEMPLATE</template><svg><text>SVG</text></svg><canvas>CANVAS</canvas>
        <iframe>IFRAME</iframe><object>OBJECT</object>
        <form>FORM<button>BUTTON</button><select><option>OPTION</option></select></form>
        <dialog>DIALOG</dialog>
        <p hidden>HIDDEN</p><div aria-hidden="true">ARIA</div><span aria-hidden="TRUE">ARIA2</span>
        <p>Kept one</p><div aria-hidden="false">Kept two</div>
        <footer>FOOTER</footer>
      </body>`));
    expect(result.text).toBe("Kept one\n\nKept two");
  });

  it("puts a line break at block elements and a space between table cells", async () => {
    const result = (await html("<h2>Head</h2><p>One<br>Two</p><ul><li>A</li><li>B</li></ul><table><tr><td>x</td><td>y</td></tr></table>"));
    expect(result.text).toBe("Head\n\nOne\nTwo\n\nA\n\nB\n\nx y");
  });

  it("treats line breaks in the source as spacing, except inside <pre>", async () => {
    const result = (await html("<p>one\n   two\tthree</p><pre>a\n  b\nc</pre>"));
    expect(result.text).toBe("one two three\n\na\nb\nc");
  });

  it("returns only <article> or <main> when it holds enough text", async () => {
    const long = "Long article sentence. ".repeat(40);
    const result = (await html(`<body><div>Sidebar noise</div><article><p>${long}</p></article><div>More noise</div></body>`));
    expect(result.text).toBe(long.trim());
    const main = (await html(`<body><div>Noise</div><main><p>${long}</p></main></body>`));
    expect(main.text).toBe(long.trim());
  });

  it("uses the whole body when <article> is short", async () => {
    const result = (await html("<body><div>Around</div><article><p>Short</p></article></body>"));
    expect(result.text).toBe("Around\n\nShort");
  });

  it("picks the largest of several candidates", async () => {
    const long = "word ".repeat(300).trim();
    const result = (await html(`<article><p>${"tiny ".repeat(110)}</p></article><article><p>${long}</p></article>`));
    expect(result.text).toBe(long);
  });

  it("removes U+0000 and other control characters", async () => {
    const result = (await html("<title>a\u0001b</title><p>x\u0000y\u0007z\u009Fw</p>"));
    expect(result.title).toBe("ab");
    // The parser turns U+0000 in text into nothing or U+FFFD; neither may be U+0000.
    expect(result.text).not.toMatch(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/);
    expect((await extractPage("text", "a\u0000b\u0008c\u001Bd", LIMITS)).text).toBe("abcd");
  });

  it("collapses spaces and caps blank lines at one", async () => {
    expect((await extractPage("text", "  a    b \r\n\r\n\n\n\n c  d  \n", LIMITS)).text).toBe("a b\n\nc d");
  });

  it("repairs a lone surrogate", async () => {
    expect((await extractPage("text", "a\uD83Db", LIMITS)).text).toBe("a�b");
  });

  it("cuts every output to its limit", async () => {
    const limits = { ...LIMITS, maxTextChars: 50, maxTitleChars: 10, maxDescriptionChars: 20 };
    const result = (await html(
      `<title>${"T".repeat(100)}</title><meta name="description" content="${"D".repeat(100)}"><p>${"x".repeat(1000)}</p>`,
      limits,
    ));
    expect(result.title).toBe("T".repeat(10));
    expect(result.description).toBe("D".repeat(20));
    expect(result.text).toBe("x".repeat(50));
    expect((await extractPage("text", "y".repeat(1000), limits)).text).toHaveLength(50);
  });

  it("does not cut through a surrogate pair", async () => {
    const result = (await extractPage("text", `ab${"😀".repeat(10)}`, { ...LIMITS, maxTextChars: 5 }));
    expect(result.text).toBe("ab😀");
  });

  // Its own limit is part of the test: under a second, where a walk that copies
  // each element's text as it leaves it took 11 (USE-234).
  it("survives 50 000 nested elements", async () => {
    const page = `${"<div>".repeat(50_000)}deep text${"</div>".repeat(50_000)}`;
    expect((await html(page)).text).toBe("deep text");
  }, 5_000);

  it("returns empty text for an empty or text-free page", async () => {
    expect((await html(""))).toEqual({ title: null, description: null, text: "", truncated: false });
    expect((await html("<html><body><script>x()</script></body></html>")).text).toBe("");
  });

  it("copes with broken markup", async () => {
    const result = (await html("<p>one<p>two</b></i><div><span>three<title>late title</title>"));
    expect(result.text).toBe("one\n\ntwo\n\nthree");
    expect(result.title).toBe("late title");
  });

  it("returns plain text as is, with no title", async () => {
    expect((await extractPage("text", "<b>not markup</b>\nline two", LIMITS))).toEqual({
      title: null,
      description: null,
      text: "<b>not markup</b>\nline two",
      truncated: false,
    });
  });
});

describe("extractPage, hostile pages", () => {
  const MAX = 2 * 1024 * 1024;
  const fill = (unit: string, bytes = MAX) => unit.repeat(Math.floor(bytes / unit.length));
  const distinct = (count: number) => Array.from({ length: count }, (_, i) => `<b a=${i}>`).join("");

  // Worst cases at the 2 MiB body cap. Each one made the parser, or an earlier
  // version of this file, do work or build nodes far out of proportion to its size.
  const shapes: [string, () => string][] = [
    ["one long title, then tens of thousands of empty ones", () => `<title>x${" ".repeat(1024 * 1024)}</title>${"<title></title>".repeat(69_000)}`],
    ["blank titles only", () => fill("<title> </title>")],
    ["unclosed formatting tags", () => fill("<b>")],
    ["deep nesting", () => fill("<div>")],
    ["formatting tags that are rebuilt for every paragraph", () => `<p>${distinct(60_000)}${fill("<p>x", MAX / 2)}`],
    ["a long formatting list searched by every link", () => distinct(45_000) + fill("<a></a>", MAX - 500_000)],
    ["stray end tags under deep nesting", () => "<b>".repeat(90_000) + fill("</x>", MAX - 270_000)],
    ["one tag with 300 000 attributes", () => `<p ${Array.from({ length: 300_000 }, (_, i) => `a${i.toString(36)}`).join(" ")}>`],
    ["text split by comments", () => fill("a<!---->")],
    ["nested tables", () => fill("<table><tr><td>")],
    ["meta tags only", () => fill('<meta name="a" content="b">')],
    ["an ordinary page that is simply large", () => fill('<div class="c"><p>Ordinary text with <a href="/x">a link</a>.</p></div>\n')],
  ];

  // The parse budget is 2 s, so the slowest shape takes about that long.
  // The rest of the allowance is for a slow CI machine.
  const BUDGET_MS = LIMITS.maxParseMs + 3000;

  it.each(shapes)("extracts %s within the time budget", async (_name, build) => {
    const page = build();
    const started = performance.now();
    const result = await extractPage("html", page, LIMITS);
    expect(performance.now() - started).toBeLessThan(BUDGET_MS);
    expect(result.text.length).toBeLessThanOrEqual(LIMITS.maxTextChars);
  }, 30_000);

  it("looks at the title once: the first one with anything in it wins", async () => {
    const result = await html("<title> </title><title>First</title><title>Second</title><p>x</p>");
    expect(result.title).toBe("First");
  });

  it("stops at the node cap and returns what it had, marked truncated", async () => {
    const page = Array.from({ length: 5000 }, (_, i) => `<p>para${i}.</p>`).join("");
    const result = await html(page, { ...LIMITS, maxParseNodes: 1000 });
    expect(result.truncated).toBe(true);
    expect(result.text).toContain("para0.");
    expect(result.text).toContain("para400.");
    expect(result.text).not.toContain("para600.");
    expect((await html(page)).truncated).toBe(false);
  });

  it("stops inside a single tag that would copy thousands of elements", async () => {
    // Each <p> makes the parser rebuild every open formatting element.
    const page = `<title>T</title><p>${distinct(5000)}${"<p>x".repeat(1000)}`;
    const result = await html(page, { ...LIMITS, maxParseNodes: 20_000 });
    expect(result).toMatchObject({ title: "T", truncated: true });
  });

  it("keeps memory bounded for 2 MiB of unclosed tags", async () => {
    const page = fill("<b>");
    const before = process.memoryUsage().heapUsed;
    const result = await extractPage("html", page, LIMITS);
    // Unbounded, this page builds about 700 000 nodes and 500 MiB of heap.
    // Bounded, it measured about 95 MiB; the allowance is for uncollected garbage.
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(300 * 1024 * 1024);
    expect(result.truncated).toBe(true);
  });

  it("stops at the time budget and returns what it had, marked truncated", async () => {
    const page = `<title>T</title><p>early text</p>${distinct(45_000)}${fill("<a></a>", MAX - 500_000)}`;
    const started = performance.now();
    const result = await html(page, { ...LIMITS, maxParseMs: 100 });
    expect(performance.now() - started).toBeLessThan(2000);
    expect(result).toMatchObject({ title: "T", truncated: true });
    expect(result.text).toContain("early text");
  });

  it("pauses while parsing a slow page and stops when asked to", async () => {
    const page = distinct(45_000) + fill("<a></a>", MAX - 500_000);
    let asked = 0;
    const started = performance.now();
    const result = await extractPage("html", page, LIMITS, {
      shouldStop: () => {
        asked += 1;
        return asked >= 3;
      },
    });
    expect(asked).toBe(3);
    expect(result.truncated).toBe(true);
    expect(performance.now() - started).toBeLessThan(1500);
  });

  it("removes bidirectional control characters from every output", async () => {
    const bidi = "‪‫‬‭‮⁦⁧⁨⁩";
    const result = await html(
      `<title>in${bidi}voice</title><meta name="description" content="de${bidi}sc"><p>exe.${bidi}fdp</p>`,
    );
    expect(result).toMatchObject({ title: "invoice", description: "desc", text: "exe.fdp" });
    expect((await extractPage("text", `a${bidi}b`, LIMITS)).text).toBe("ab");
  });
});
