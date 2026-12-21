// The made-up account and items in the Play listing's screenshots (USE-215).
// Everything here is invented for the pictures: example.com addresses, made-up
// notes and posters, and no one's real data (CLAUDE.md rule 5). The letters
// are the designer's, from the screenshot plan on USE-215 (comment 37d25463).

export const ACCOUNT = "reader@example.com";

/**
 * Each item, in the order it is saved: oldest first, so the home list, newest
 * first, reads D, G, A, E, B, F, H. `description` is what the stand-in
 * describe server answers for it (describe-stand-in.mjs). The links are
 * addresses example.com answers with a page: a save starts the worker at
 * once, which fetches a link before describing it, and example.com answers
 * 404 for any path but its first page.
 */
export const ITEMS = [
  {
    letter: "H",
    kind: "image",
    // Wider than tall, which is how the stand-in tells it from G.
    picture: { width: 1350, height: 1080, lines: ["Example Line", "Morning departures", "08:12", "08:42", "09:12"] },
    description: {
      title: "Morning train times",
      summary: "A timetable of morning departures on the Example Line: 08:12, 08:42 and 09:12.",
      itemType: "image",
      tags: ["travel"],
    },
  },
  {
    letter: "F",
    kind: "note",
    note: "Bike tyre: 700x28, pump to 80 psi",
    // Saved with "Don't analyze": the worker never describes it.
    skipAi: true,
  },
  {
    letter: "B",
    kind: "link",
    url: "https://example.com/?guide=repot-a-houseplant",
    description: {
      title: "How to repot a houseplant",
      summary: "A step-by-step guide to moving a houseplant into a bigger pot without harming its roots.",
      itemType: "article",
      tags: ["plants", "how-to"],
    },
  },
  {
    letter: "E",
    kind: "note",
    note: "Gift ideas: a reading lamp, warm socks, a plant stand",
    description: {
      title: "Gift ideas",
      summary: "A short list of gift ideas: a reading lamp, warm socks and a plant stand.",
      itemType: "note",
      tags: ["gifts"],
    },
  },
  {
    letter: "A",
    kind: "link",
    url: "https://example.com/?recipe=lemon-garlic-spaghetti",
    description: {
      title: "Lemon and garlic spaghetti",
      summary: "A quick recipe for spaghetti tossed with lemon, garlic and olive oil.",
      itemType: "recipe",
      tags: ["recipe", "pasta", "dinner"],
    },
  },
  {
    letter: "G",
    kind: "image",
    // Taller than wide.
    picture: { width: 1080, height: 1350, lines: ["Community garden open day.", "Saturday, 10:00 to 16:00.", "Free seedlings."] },
    description: {
      title: "Community garden open day",
      summary: "A poster for a community garden open day on Saturday, from 10:00 to 16:00.",
      itemType: "event",
      tags: ["events", "garden"],
    },
  },
  {
    letter: "D",
    kind: "link",
    url: "https://example.com/?article=learning-to-draw",
    // Saved last, once the others are described. The stand-in holds its
    // describe request open, so the pictures show it still being read
    // ("Reading this page…"). The worker gives up on it after a minute.
    hold: true,
  },
];

/** C is never saved: screen 5 shows its address typed into the Add sheet. */
export const TYPED_ADDRESS = "https://example.com/articles/sleep-and-memory";

/** The word screen 2 searches for. It is only in the text of G's picture, not in its description. */
export const SEARCH_WORD = "seedlings";
