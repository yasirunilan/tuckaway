import { defaultTreeAdapter, Parser, type DefaultTreeAdapterMap, type TreeAdapter } from "parse5";

export type ExtractLimits = {
  maxTextChars: number;
  maxTitleChars: number;
  maxDescriptionChars: number;
  /** Elements, text nodes and comments the parser may create before it is stopped. */
  maxParseNodes: number;
  /** Time the parser may spend on one page before it is stopped. */
  maxParseMs: number;
};

export type ExtractOptions = {
  /** Asked between slices of parsing. When true, parsing ends early. */
  shouldStop?: () => boolean;
};

export type Extracted = {
  title: string | null;
  description: string | null;
  text: string;
  /** Parsing was stopped at a limit, so the end of the page is missing. */
  truncated: boolean;
};

// The part of parse5's tree this file reads.
type Node = {
  nodeName: string;
  tagName?: string;
  value?: string;
  attrs?: { name: string; value: string }[];
  childNodes?: Node[];
};

const SKIPPED = new Set([
  "script", "style", "noscript", "template", "svg", "canvas", "iframe", "object", "embed",
  "head", "nav", "header", "footer", "aside", "form", "button", "select", "dialog",
]);

const BLOCKS = new Set([
  "p", "div", "li", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "section", "blockquote", "pre",
  "article", "main", "ul", "ol", "dl", "dt", "dd", "table", "figure", "figcaption", "hr", "address",
]);

const MIN_MAIN_CHARS = 500;

// The page is fed to the parser in pieces this size, with the limits checked
// in between. Small, because one piece of hostile markup can cost far more
// than its size suggests.
const PARSE_CHUNK_CHARS = 2048;
// After this long without a pause, let timers and aborts run.
const YIELD_AFTER_MS = 25;

class NodeLimitReached extends Error {}

type ParsedPage = { document: Node; truncated: boolean };

/**
 * Parse under a node cap and a time budget, and return the tree built so far
 * when either is reached. Hostile markup can make an HTML parser do work, and
 * build nodes, out of all proportion to the size of the page.
 */
async function parseBounded(html: string, limits: ExtractLimits, shouldStop: () => boolean): Promise<ParsedPage> {
  let nodes = 0;
  const count = () => {
    nodes += 1;
    // Thrown from inside the parser: one tag can make it copy thousands of
    // open elements, so waiting for the end of a chunk would be too late.
    if (nodes > limits.maxParseNodes) throw new NodeLimitReached();
  };
  const adapter: TreeAdapter<DefaultTreeAdapterMap> = {
    ...defaultTreeAdapter,
    createElement(tagName, namespaceURI, attrs) {
      count();
      return defaultTreeAdapter.createElement(tagName, namespaceURI, attrs);
    },
    createCommentNode(data) {
      count();
      return defaultTreeAdapter.createCommentNode(data);
    },
    insertText(parentNode, text) {
      const before = parentNode.childNodes.length;
      defaultTreeAdapter.insertText(parentNode, text);
      if (parentNode.childNodes.length > before) count();
    },
    insertTextBefore(parentNode, text, referenceNode) {
      const before = parentNode.childNodes.length;
      defaultTreeAdapter.insertTextBefore(parentNode, text, referenceNode);
      if (parentNode.childNodes.length > before) count();
    },
  };

  const parser = new Parser({ treeAdapter: adapter });
  const started = performance.now();
  let lastPause = started;
  let truncated = false;

  try {
    for (let offset = 0; ; offset += PARSE_CHUNK_CHARS) {
      const end = offset + PARSE_CHUNK_CHARS;
      const last = end >= html.length;
      parser.tokenizer.write(html.slice(offset, end), last);
      if (last) break;

      const now = performance.now();
      if (now - started > limits.maxParseMs) {
        truncated = true;
        break;
      }
      if (now - lastPause > YIELD_AFTER_MS) {
        // Parsing is synchronous. Without this pause the deadline and the
        // caller's abort could not be noticed until it was over.
        await new Promise((resolve) => setImmediate(resolve));
        lastPause = performance.now();
        if (shouldStop()) {
          truncated = true;
          break;
        }
      }
    }
  } catch (error) {
    if (!(error instanceof NodeLimitReached)) throw error;
    truncated = true;
  }

  return { document: parser.document as unknown as Node, truncated };
}

// Everything in C0 and C1 except tab and newline (Postgres rejects U+0000 in
// text), and the bidirectional controls, which can make text display in a
// different order from the one it is stored and searched in.
const CONTROL_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;

function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max;
  // Do not leave half of a surrogate pair at the end.
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end).trimEnd();
}

function clean(raw: string, max: number): string {
  const text = raw
    .toWellFormed()
    .replace(/\r\n?/g, "\n")
    .replace(CONTROL_CHARS, "")
    .replace(/[  ]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return cut(text, max);
}

function oneLine(raw: string | undefined, max: number): string | null {
  if (!raw) return null;
  return clean(raw.replace(/\s+/g, " "), max) || null;
}

function attr(node: Node, name: string): string | undefined {
  return node.attrs?.find((entry) => entry.name === name)?.value;
}

function isHidden(node: Node): boolean {
  return attr(node, "hidden") !== undefined || attr(node, "aria-hidden")?.trim().toLowerCase() === "true";
}

type Region = { start: number; end: number; chars: number };

async function extractHtml(html: string, limits: ExtractLimits, shouldStop: () => boolean): Promise<Extracted> {
  const { document, truncated } = await parseBounded(html, limits, shouldStop);

  const meta = new Map<string, string>();
  // Decided once, by the first <title> with anything in it. Later titles are
  // not looked at, so a page full of them costs nothing extra.
  let titleTag: string | undefined;
  const readMeta = (node: Node) => {
    const key = (attr(node, "property") ?? attr(node, "name"))?.trim().toLowerCase();
    const content = attr(node, "content");
    if (key && content?.trim() && !meta.has(key)) meta.set(key, content);
  };
  const readTitle = (node: Node) => {
    if (titleTag !== undefined) return;
    const text = (node.childNodes ?? []).map((child) => child.value ?? "").join("");
    if (/\S/.test(text)) titleTag = text;
  };

  // Kept text in document order. Regions are index ranges into it, so each
  // candidate's text is a slice and the tree is walked once.
  const pieces: string[] = [];
  let chars = 0;
  const emit = (piece: string) => {
    pieces.push(piece);
    chars += piece.length;
  };
  let main: Region | null = null;
  let firstH1: Region | null = null;

  type Frame = { node: Node; inPre: boolean; open?: { start: number; chars: number } };
  // An explicit stack, not recursion: a hostile page can nest elements far
  // deeper than the call stack allows.
  const stack: Frame[] = [{ node: document, inPre: false }];

  while (stack.length > 0) {
    const frame = stack.pop() as Frame;
    const { node } = frame;

    if (frame.open) {
      // Leaving an element.
      const tag = node.tagName as string;
      const region: Region = { start: frame.open.start, end: pieces.length, chars: chars - frame.open.chars };
      if (tag === "h1" && firstH1 === null) firstH1 = region;
      if ((tag === "article" || tag === "main") && (main === null || region.chars > main.chars)) {
        main = region;
      }
      if (BLOCKS.has(tag)) emit("\n");
      else if (tag === "td" || tag === "th") emit(" ");
      continue;
    }

    if (node.nodeName === "#text") {
      const value = node.value ?? "";
      // Outside <pre>, line breaks in the source are only spacing.
      emit(frame.inPre ? value : value.replace(/[ \t\n\r\f]+/g, " "));
      continue;
    }

    const tag = node.tagName;
    if (tag !== undefined) {
      if (tag === "meta") {
        readMeta(node);
        continue;
      }
      if (tag === "head") {
        for (const child of node.childNodes ?? []) {
          if (child.tagName === "meta") readMeta(child);
          else if (child.tagName === "title") readTitle(child);
        }
        continue;
      }
      if (tag === "title") {
        readTitle(node);
        continue;
      }
      if (SKIPPED.has(tag) || isHidden(node)) continue;
      if (tag === "br") {
        emit("\n");
        continue;
      }
      if (BLOCKS.has(tag)) emit("\n");
      stack.push({ node, inPre: frame.inPre, open: { start: pieces.length, chars } });
    }

    const children = node.childNodes ?? [];
    const inPre = frame.inPre || tag === "pre";
    for (let index = children.length - 1; index >= 0; index -= 1) {
      stack.push({ node: children[index], inPre });
    }
  }

  const textOf = (region: Region) => pieces.slice(region.start, region.end).join("");
  const h1 = firstH1 as Region | null;
  const candidate = main as Region | null;

  let text = "";
  if (candidate && candidate.chars >= MIN_MAIN_CHARS) {
    const mainText = clean(textOf(candidate), limits.maxTextChars);
    if (mainText.length >= MIN_MAIN_CHARS) text = mainText;
  }
  if (text === "") text = clean(pieces.join(""), limits.maxTextChars);

  return {
    title:
      oneLine(meta.get("og:title"), limits.maxTitleChars) ??
      oneLine(titleTag, limits.maxTitleChars) ??
      oneLine(meta.get("twitter:title"), limits.maxTitleChars) ??
      oneLine(h1 ? textOf(h1) : undefined, limits.maxTitleChars),
    description:
      oneLine(meta.get("og:description"), limits.maxDescriptionChars) ??
      oneLine(meta.get("description"), limits.maxDescriptionChars) ??
      oneLine(meta.get("twitter:description"), limits.maxDescriptionChars),
    text,
    truncated,
  };
}

/**
 * Turn a decoded page into plain text. The result holds no markup, no
 * attributes and no addresses lifted from the page. It is still untrusted.
 */
export async function extractPage(
  kind: "html" | "text",
  decoded: string,
  limits: ExtractLimits,
  options: ExtractOptions = {},
): Promise<Extracted> {
  if (kind === "text") {
    return { title: null, description: null, text: clean(decoded, limits.maxTextChars), truncated: false };
  }
  return extractHtml(decoded, limits, options.shouldStop ?? (() => false));
}
