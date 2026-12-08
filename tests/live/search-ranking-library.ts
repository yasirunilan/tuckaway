// The made-up library for the live check of search order (USE-42). Everything
// here is invented. 300 items: 12 targets, 12 distractors and 276 fillers on
// everyday subjects, 48 of which hold exactly one of the 12 common words (4
// each), as a real library would. The free dry run in
// search-ranking.live.test.ts checks, against the database, that every target
// holds none of its query's words, every distractor and every one of those 48
// fillers exactly one, and every other filler none.

export type LiveItem = { title: string; summary: string; tags: string[] };

export type LivePair = {
  /** The query, written so that none of its words is in its target. */
  query: string;
  /** The word the distractor shares with the query. */
  word: string;
  target: LiveItem;
  distractor: LiveItem;
};

/** Queries 1 to 12: paraphrases. The target is what the query is about; the distractor only shares one word. */
export const PAIRS: readonly LivePair[] = [
  {
    query: "things to fix around the house this saturday",
    word: "saturday",
    target: { title: "Weekend repair checklist", summary: "Leaky kitchen tap, squeaky door hinge, loose shelf bracket in the hallway.", tags: ["repairs", "diy"] },
    distractor: { title: "Saturday farmers market opening hours", summary: "The market opens at eight and closes at one.", tags: ["market"] },
  },
  {
    query: "cheap flights to somewhere warm in winter",
    word: "winter",
    target: { title: "Budget airline deals", summary: "Low fares for a beach trip in January.", tags: ["travel", "deals"] },
    distractor: { title: "Winter coat sizing guide", summary: "How to measure chest and sleeve length before ordering a coat.", tags: ["clothes"] },
  },
  {
    query: "how to get my toddler to sleep through the night",
    word: "night",
    target: { title: "Bedtime routine tips", summary: "For young children who wake up often.", tags: ["parenting"] },
    distractor: { title: "Night market food stalls downtown", summary: "Street food stalls that keep open late in the centre.", tags: ["food"] },
  },
  {
    query: "quick weeknight dinner with chicken",
    word: "quick",
    target: { title: "Twenty-minute stir fry", summary: "Poultry and vegetables for busy evenings.", tags: ["recipes"] },
    distractor: { title: "Quick guide to changing a bike tyre", summary: "Levers, a spare inner tube and a pump.", tags: ["cycling"] },
  },
  {
    query: "saving money on groceries every month",
    word: "month",
    target: { title: "Supermarket budgeting tricks", summary: "Meal planning, store brands and bulk buying.", tags: ["shopping", "budget"] },
    distractor: { title: "Monthly bus pass renewal", summary: "Top up the travel card before the first.", tags: ["transport"] },
  },
  {
    query: "learning to play guitar as an adult beginner",
    word: "play",
    target: { title: "First chords and strumming patterns", summary: "For grown-ups starting out on six strings.", tags: ["music"] },
    distractor: { title: "Play schedule for the football league", summary: "Matches for the under-tens team.", tags: ["football"] },
  },
  {
    query: "staying focused while working from home",
    word: "home",
    target: { title: "Remote job productivity", summary: "A quiet desk corner, timers and fewer distractions.", tags: ["career"] },
    distractor: { title: "Home insurance renewal letter", summary: "The policy renewal is due in March.", tags: ["insurance"] },
  },
  {
    query: "best hiking trails near the coast",
    word: "best",
    target: { title: "Clifftop walking routes", summary: "Paths with sea views and steep steps down to the sand.", tags: ["walking"] },
    distractor: { title: "Best before dates on canned food", summary: "What the dates on tins mean.", tags: ["food"] },
  },
  {
    query: "what to pack for a week of camping",
    word: "week",
    target: { title: "Tent and stove gear list", summary: "Sleeping bag, stove and rain gear for seven nights outdoors.", tags: ["outdoors"] },
    distractor: { title: "Week planner printable", summary: "A grid of seven columns to print on A4.", tags: ["planning"] },
  },
  {
    query: "notes on improving sleep quality",
    word: "note",
    target: { title: "Rest better at bedtime", summary: "Why a dark, cool bedroom and no screens before bed help you rest better.", tags: ["health"] },
    distractor: { title: "Meeting notes from the school committee", summary: "Minutes about the summer fair and the car park.", tags: ["school"] },
  },
  {
    query: "ideas for a rainy day with kids",
    word: "day",
    target: { title: "Indoor activities for children", summary: "When the weather is wet: crafts, board games, baking.", tags: ["family"] },
    distractor: { title: "Day return train fares", summary: "Off-peak prices to the city.", tags: ["transport"] },
  },
  {
    query: "fixing a slow laptop",
    word: "slow",
    target: { title: "Speed up an old notebook computer", summary: "Clear startup apps, add memory, swap to an SSD.", tags: ["computers"] },
    distractor: { title: "Slow cooker beef stew", summary: "Brown the beef, add stock and leave it on low for eight hours.", tags: ["recipes"] },
  },
];

/** Queries 13 to 16: the item holding every word must stay first. `pair` is the index in PAIRS of the distractor that holds them. */
export const CONTROLS: readonly { query: string; pair: number }[] = [
  { query: "farmers market opening hours", pair: 0 },
  { query: "home insurance renewal", pair: 6 },
  { query: "slow cooker beef stew", pair: 11 },
  { query: "winter coat sizing guide", pair: 1 },
];

/** Queries 17 and 18: nothing in the library is about them, so they should get no meaning row. */
export const UNRELATED: readonly string[] = ["submarine sonar calibration", "medieval tapestry restoration"];

/** Four fillers for each common word, holding that word and no other word of any of the 12 queries. */
export const WORD_FILLERS: Readonly<Record<string, LiveItem[]>> = {
  saturday: [
    { title: "Saturday swimming lessons", summary: "Lesson times for the children's pool class.", tags: ["swimming"] },
    { title: "Pharmacy on Saturday", summary: "The chemist on the high street shuts at noon.", tags: ["errands"] },
    { title: "Saturday football results", summary: "Scores from the local league.", tags: ["football"] },
    { title: "Saturday bakery order", summary: "Two loaves and a dozen rolls.", tags: ["bread"] },
  ],
  winter: [
    { title: "Winter tyres for the car", summary: "Fitting dates and prices.", tags: ["car"] },
    { title: "Winter vegetable soup", summary: "Leek, carrot and potato.", tags: ["recipes"] },
    { title: "Winter boiler service", summary: "Engineer visit booked for Tuesday.", tags: ["heating"] },
    { title: "Winter pruning", summary: "Cut back the apple tree in February.", tags: ["garden"] },
  ],
  night: [
    { title: "Night bus routes", summary: "Routes that run after midnight.", tags: ["transport"] },
    { title: "Quiz night at the pub", summary: "Teams of four, entry two pounds.", tags: ["social"] },
    { title: "Night sky photography", summary: "Long exposure settings for stars.", tags: ["photography"] },
    { title: "Night shift rota", summary: "Hospital rota for March.", tags: ["rota"] },
  ],
  quick: [
    { title: "Quick tomato pasta", summary: "Ten minutes, one pan.", tags: ["recipes"] },
    { title: "Quick tax summary", summary: "Totals for the tax return.", tags: ["finance"] },
    { title: "Quick stretches for the back", summary: "Five moves for stiff shoulders.", tags: ["exercise"] },
    { title: "Quick knitting tips", summary: "Casting on and binding off.", tags: ["knitting"] },
  ],
  month: [
    { title: "Month of family birthdays", summary: "Cards to post in April.", tags: ["family"] },
    { title: "Monthly gym membership", summary: "Direct debit details.", tags: ["gym"] },
    { title: "Monthly water bill", summary: "Usage and charges.", tags: ["bills"] },
    { title: "Plant of the month", summary: "Lavender care in pots.", tags: ["garden"] },
  ],
  play: [
    { title: "Play dough recipe", summary: "Flour, salt, water and food colouring.", tags: ["crafts"] },
    { title: "School play costumes", summary: "Costumes for the nativity.", tags: ["school"] },
    { title: "Playlist for the car", summary: "Songs for the long drive.", tags: ["music"] },
    { title: "Play area rules at the park", summary: "No dogs and no bikes inside the fence.", tags: ["park"] },
  ],
  home: [
    { title: "Home printer setup", summary: "Driver install steps.", tags: ["computers"] },
    { title: "Home phone line contract", summary: "Landline cancellation letter.", tags: ["bills"] },
    { title: "Homemade jam labels", summary: "Labels for strawberry jam jars.", tags: ["preserves"] },
    { title: "Home address change form", summary: "Form for the bank and the doctor.", tags: ["admin"] },
  ],
  best: [
    { title: "Best pizza dough", summary: "Flour and yeast ratios.", tags: ["recipes"] },
    { title: "Best sunscreen for children", summary: "Reviews of factor fifty creams.", tags: ["summer"] },
    { title: "Best wishes card for a colleague", summary: "Leaving card message.", tags: ["cards"] },
    { title: "Best garden hose", summary: "Hose reviews and prices.", tags: ["garden"] },
  ],
  week: [
    { title: "Suppers for the week", summary: "Seven suppers for the family.", tags: ["meals"] },
    { title: "Weekly bin collection", summary: "Recycling goes out on Tuesday.", tags: ["council"] },
    { title: "Weekend brunch places", summary: "Cafes serving eggs and pancakes.", tags: ["cafes"] },
    { title: "Week two of the reading challenge", summary: "Chapters to finish by Friday.", tags: ["books"] },
  ],
  note: [
    { title: "Note to the plumber", summary: "Spare key is under the pot.", tags: ["plumbing"] },
    { title: "Notebook for the pottery course", summary: "Glaze recipes and kiln temperatures.", tags: ["pottery"] },
    { title: "Thank you note for the neighbours", summary: "For watering the plants.", tags: ["neighbours"] },
    { title: "Note from the vet", summary: "Tablets twice daily for the dog.", tags: ["pets"] },
  ],
  day: [
    { title: "Day trip to the zoo", summary: "Tickets and the bus timetable.", tags: ["outings"] },
    { title: "Sports day at school", summary: "Races start at ten.", tags: ["school"] },
    { title: "Daytime television schedule", summary: "Quiz shows and cookery programmes.", tags: ["television"] },
    { title: "Day nursery fees", summary: "Fees for three mornings.", tags: ["childcare"] },
  ],
  slow: [
    { title: "Slow puncture on the bike", summary: "Inner tube patch kit.", tags: ["cycling"] },
    { title: "Slow drain in the bathroom", summary: "Baking soda and vinegar.", tags: ["plumbing"] },
    { title: "Slow fashion brands", summary: "Second-hand clothing shops.", tags: ["clothes"] },
    { title: "Slow worm in the garden", summary: "A legless lizard under the log pile.", tags: ["wildlife"] },
  ],
};

// Everyday subjects for the other 228 fillers, each in four forms. None holds
// a word of the 12 queries; the dry run checks it.
const SUBJECTS: readonly [string, string][] = [
  ["tomato seedlings", "garden"],
  ["rose pruning", "garden"],
  ["the compost bin", "garden"],
  ["lawn mower blades", "garden"],
  ["basil and mint pots", "garden"],
  ["a dentist appointment", "health"],
  ["eye test results", "health"],
  ["the flu vaccine", "health"],
  ["physio exercises for the knee", "health"],
  ["vitamin D dosage", "health"],
  ["car tyre pressure", "car"],
  ["an oil change for the hatchback", "car"],
  ["a parking permit", "car"],
  ["the electricity bill", "bills"],
  ["a water meter reading", "bills"],
  ["the broadband contract", "bills"],
  ["a council tax letter", "bills"],
  ["passport photo rules", "travel"],
  ["a visa form for Canada", "travel"],
  ["museum ticket prices", "leisure"],
  ["theatre tickets", "leisure"],
  ["library book due dates", "leisure"],
  ["a piano tuner", "music"],
  ["a birthday cake recipe", "food"],
  ["lentil soup", "food"],
  ["a sourdough starter", "food"],
  ["pancake batter", "food"],
  ["olive oil brands", "food"],
  ["the dog's vaccination record", "pets"],
  ["cat litter brands", "pets"],
  ["a goldfish tank filter", "pets"],
  ["bike chain lubricant", "sport"],
  ["tennis racket strings", "sport"],
  ["swimming goggles", "sport"],
  ["cleaning a yoga mat", "sport"],
  ["printer ink cartridges", "tech"],
  ["a phone screen protector", "tech"],
  ["a wifi router password reset", "tech"],
  ["smart speaker setup", "tech"],
  ["a wedding gift list", "family"],
  ["the school uniform shop", "family"],
  ["a family photo album", "family"],
  ["baby shower invitations", "family"],
  ["moving boxes and tape", "chores"],
  ["window cleaning", "chores"],
  ["carpet stain removal", "chores"],
  ["the dishwasher filter", "chores"],
  ["laundry symbols", "chores"],
  ["the tax return deadline", "finance"],
  ["a pension statement", "finance"],
  ["a bank card replacement", "finance"],
  ["mortgage rate comparison", "finance"],
  ["a knitting pattern for a scarf", "hobby"],
  ["watercolour brushes", "hobby"],
  ["the jigsaw puzzle club", "hobby"],
  ["bird feeder seeds", "hobby"],
  ["chess club fees", "hobby"],
];

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const FORMS: readonly ((subject: string, tag: string) => LiveItem)[] = [
  (subject, tag) => ({ title: `Reminder about ${subject}`, summary: `A short reminder about ${subject}.`, tags: [tag, "reminders"] }),
  (subject, tag) => ({ title: `${capital(subject)}: price comparison`, summary: `Prices for ${subject} from three shops.`, tags: [tag, "prices"] }),
  (subject, tag) => ({ title: `Article on ${subject}`, summary: `An article explaining ${subject} in plain words.`, tags: [tag, "reading"] }),
  (subject, tag) => ({ title: `Receipt for ${subject}`, summary: `Receipt and order number for ${subject}.`, tags: [tag, "receipts"] }),
];

export const GENERIC_FILLERS: readonly LiveItem[] = SUBJECTS.flatMap(([subject, tag]) => FORMS.map((form) => form(subject, tag)));

/** Every item, with its role. The order is fixed, so a run's positions can be compared with another's. */
export type LibraryEntry = { item: LiveItem } & (
  | { role: "target"; pair: number }
  | { role: "distractor"; pair: number }
  | { role: "word-filler"; word: string }
  | { role: "filler" }
);

export const LIBRARY: readonly LibraryEntry[] = [
  ...PAIRS.map((pair, n) => ({ item: pair.target, role: "target" as const, pair: n })),
  ...PAIRS.map((pair, n) => ({ item: pair.distractor, role: "distractor" as const, pair: n })),
  ...Object.entries(WORD_FILLERS).flatMap(([word, items]) => items.map((item) => ({ item, role: "word-filler" as const, word }))),
  ...GENERIC_FILLERS.map((item) => ({ item, role: "filler" as const })),
];

/**
 * What is embedded for an item: its title, summary, tags and note, one per
 * line, the way the worker joins them. The note of a library item is its title.
 */
export const embedText = (item: LiveItem) => [item.title, item.summary, item.tags.join(" "), item.title].join("\n");
