import { describe, expect, it } from "vitest";

import { extractPage } from "./extract";

const LIMITS = { maxTextChars: 200_000, maxTitleChars: 500, maxDescriptionChars: 1000 };
const html = (page: string, limits = LIMITS) => extractPage("html", page, limits);

describe("extractPage, title and description", () => {
  const head = (tags: string) => `<html><head>${tags}</head><body><h1>From heading</h1><p>Body</p></body></html>`;

  it("prefers og:title, then <title>, then twitter:title, then the first <h1>", () => {
    const og = '<meta property="og:title" content="From og">';
    const title = "<title>From title</title>";
    const twitter = '<meta name="twitter:title" content="From twitter">';
    expect(html(head(twitter + title + og)).title).toBe("From og");
    expect(html(head(twitter + title)).title).toBe("From title");
    expect(html(head(twitter)).title).toBe("From twitter");
    expect(html(head("")).title).toBe("From heading");
    expect(html("<p>No title anywhere</p>").title).toBeNull();
  });

  it("skips an empty candidate", () => {
    expect(html(head('<meta property="og:title" content="  "><title> </title>')).title).toBe("From heading");
  });

  it("prefers og:description, then the description tag, then twitter:description", () => {
    const og = '<meta property="og:description" content="From og">';
    const plain = '<meta name="description" content="From meta">';
    const twitter = '<meta name="twitter:description" content="From twitter">';
    expect(html(head(twitter + plain + og)).description).toBe("From og");
    expect(html(head(twitter + plain)).description).toBe("From meta");
    expect(html(head(twitter)).description).toBe("From twitter");
    expect(html(head("")).description).toBeNull();
  });

  it("decodes entities and puts the title on one line", () => {
    const result = html("<title>Tom &amp; Jerry &lt;3\n   &#x2014; caf&eacute;</title><p>Fish &amp; chips&nbsp;&copy;</p>");
    expect(result.title).toBe("Tom & Jerry <3 — café");
    expect(result.text).toBe("Fish & chips ©");
  });

  it("returns text only, with no markup, attributes or addresses from the page", () => {
    const result = html(
      '<head><meta property="og:image" content="https://img.example/secret.png"></head>' +
        '<body><p>See <a href="https://link.example/x" title="tip">this <b>bold</b> link</a><img src="https://img.example/a.png" alt="alt"></p></body>',
    );
    expect(result.text).toBe("See this bold link");
    expect(JSON.stringify(result)).not.toMatch(/example|href|<|tip|alt/);
  });
});

describe("extractPage, text", () => {
  it("leaves out script, style, hidden and page-furniture text", () => {
    const result = html(`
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
      </body>`);
    expect(result.text).toBe("Kept one\n\nKept two");
  });

  it("puts a line break at block elements and a space between table cells", () => {
    const result = html("<h2>Head</h2><p>One<br>Two</p><ul><li>A</li><li>B</li></ul><table><tr><td>x</td><td>y</td></tr></table>");
    expect(result.text).toBe("Head\n\nOne\nTwo\n\nA\n\nB\n\nx y");
  });

  it("treats line breaks in the source as spacing, except inside <pre>", () => {
    const result = html("<p>one\n   two\tthree</p><pre>a\n  b\nc</pre>");
    expect(result.text).toBe("one two three\n\na\nb\nc");
  });

  it("returns only <article> or <main> when it holds enough text", () => {
    const long = "Long article sentence. ".repeat(40);
    const result = html(`<body><div>Sidebar noise</div><article><p>${long}</p></article><div>More noise</div></body>`);
    expect(result.text).toBe(long.trim());
    const main = html(`<body><div>Noise</div><main><p>${long}</p></main></body>`);
    expect(main.text).toBe(long.trim());
  });

  it("uses the whole body when <article> is short", () => {
    const result = html("<body><div>Around</div><article><p>Short</p></article></body>");
    expect(result.text).toBe("Around\n\nShort");
  });

  it("picks the largest of several candidates", () => {
    const long = "word ".repeat(300).trim();
    const result = html(`<article><p>${"tiny ".repeat(110)}</p></article><article><p>${long}</p></article>`);
    expect(result.text).toBe(long);
  });

  it("removes U+0000 and other control characters", () => {
    const result = html("<title>a\u0001b</title><p>x\u0000y\u0007z\u009Fw</p>");
    expect(result.title).toBe("ab");
    // The parser turns U+0000 in text into nothing or U+FFFD; neither may be U+0000.
    expect(result.text).not.toMatch(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/);
    expect(extractPage("text", "a\u0000b\u0008c\u001Bd", LIMITS).text).toBe("abcd");
  });

  it("collapses spaces and caps blank lines at one", () => {
    expect(extractPage("text", "  a    b \r\n\r\n\n\n\n c  d  \n", LIMITS).text).toBe("a b\n\nc d");
  });

  it("repairs a lone surrogate", () => {
    expect(extractPage("text", "a\uD83Db", LIMITS).text).toBe("a�b");
  });

  it("cuts every output to its limit", () => {
    const limits = { maxTextChars: 50, maxTitleChars: 10, maxDescriptionChars: 20 };
    const result = html(
      `<title>${"T".repeat(100)}</title><meta name="description" content="${"D".repeat(100)}"><p>${"x".repeat(1000)}</p>`,
      limits,
    );
    expect(result.title).toBe("T".repeat(10));
    expect(result.description).toBe("D".repeat(20));
    expect(result.text).toBe("x".repeat(50));
    expect(extractPage("text", "y".repeat(1000), limits).text).toHaveLength(50);
  });

  it("does not cut through a surrogate pair", () => {
    const result = extractPage("text", `ab${"😀".repeat(10)}`, { ...LIMITS, maxTextChars: 5 });
    expect(result.text).toBe("ab😀");
  });

  it("survives 50 000 nested elements", () => {
    const page = `${"<div>".repeat(50_000)}deep text${"</div>".repeat(50_000)}`;
    expect(html(page).text).toBe("deep text");
  });

  it("returns empty text for an empty or text-free page", () => {
    expect(html("")).toEqual({ title: null, description: null, text: "" });
    expect(html("<html><body><script>x()</script></body></html>").text).toBe("");
  });

  it("copes with broken markup", () => {
    const result = html("<p>one<p>two</b></i><div><span>three<title>late title</title>");
    expect(result.text).toBe("one\n\ntwo\n\nthree");
    expect(result.title).toBe("late title");
  });

  it("returns plain text as is, with no title", () => {
    expect(extractPage("text", "<b>not markup</b>\nline two", LIMITS)).toEqual({
      title: null,
      description: null,
      text: "<b>not markup</b>\nline two",
    });
  });
});
