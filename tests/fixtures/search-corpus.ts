// A made-up library and the searches a person might run on it, from the
// USE-132 study (moved here by USE-135). Every address is on example.com or
// example.org; no real person, page or account. tests/db/words-parity.test.ts
// cuts every field of every item, and tests/db/search-fingerprints.test.ts
// ranks it (USE-138). The items are frozen: they feed the "search" set of
// src/lib/search/words/version.test.ts.

export type CorpusItem = {
  key: string;
  kind: "link" | "image" | "note";
  url?: string;
  note?: string;
  title: string;
  summary: string;
  tags: string[];
  text: string;
};

export type CorpusQuery = { q: string; want: string[] };

export const corpusItems: readonly CorpusItem[] = [
  { key: "sourdough", kind: "link", url: "https://example.com/baking/sourdough-starter-guide", title: "How to keep a sourdough starter alive", summary: "A guide to feeding a sourdough starter, with flour ratios and a weekly schedule.", tags: ["baking", "bread", "recipe"], text: "Feed your starter every day with equal weights of flour and water. Keep it at room temperature. Bubbles and a sour smell mean it is active. Discard half before each feeding." },
  { key: "banana", kind: "link", url: "https://example.com/recipes/banana-bread", title: "Banana bread with walnuts", summary: "A one-bowl recipe for moist banana bread with chopped walnuts.", tags: ["baking", "recipe", "dessert"], text: "Mash three ripe bananas. Mix with melted butter, sugar, one egg and flour. Fold in walnuts. Bake for an hour at 175 degrees." },
  { key: "pricing", kind: "link", url: "https://example.com/blog/pricing-guide", title: "Choosing a price for your first product", summary: "Advice on pricing a software product: value-based pricing, tiers and discounts.", tags: ["business", "pricing", "startup"], text: "Most founders set prices too low. Start from the value the customer gets. Offer three tiers. Avoid permanent discounts." },
  { key: "invoice", kind: "image", title: "Invoice 4471 from Northwind Supplies", summary: "An invoice for office chairs, total 1,240.00, due 15 January 2027.", tags: ["invoice", "finance", "office"], text: "NORTHWIND SUPPLIES Invoice no. 4471 Date 15 December 2026 Item: office chair x4 Total 1,240.00 Payment due 15 January 2027" },
  { key: "receipt", kind: "image", title: "Grocery receipt from Corner Market", summary: "A receipt for groceries: apples, milk, coffee beans and rice.", tags: ["receipt", "groceries", "shopping"], text: "CORNER MARKET apples 3.20 milk 1.10 coffee beans 8.50 rice 4.00 TOTAL 16.80 card ending 0000" },
  { key: "flight", kind: "image", title: "Boarding pass to Lisbon", summary: "A boarding pass for flight EX204 to Lisbon, seat 14C, gate B7.", tags: ["travel", "flight", "boarding pass"], text: "BOARDING PASS EX204 FROM Colombo TO Lisbon SEAT 14C GATE B7 BOARDING 06:40" },
  { key: "hotel", kind: "link", url: "https://example.org/stays/harbour-view-hotel", title: "Harbour View Hotel, Lisbon", summary: "A small hotel near the river in Lisbon with rooms from 90 euros a night.", tags: ["travel", "hotel", "lisbon"], text: "Rooms overlook the harbour. Breakfast included. Ten minutes on foot to the old town. Free cancellation until two days before arrival." },
  { key: "running", kind: "link", url: "https://example.com/fitness/couch-to-5k", title: "Couch to 5K running plan", summary: "A nine-week plan that takes a beginner from walking to running five kilometres.", tags: ["fitness", "running", "health"], text: "Week one alternates sixty seconds of jogging with ninety seconds of walking. Run three times a week. Rest days matter." },
  { key: "shoes", kind: "link", url: "https://example.com/reviews/trail-shoes-2026", title: "The best trail shoes of 2026", summary: "A review of trail running shoes for grip, comfort and durability.", tags: ["running", "shoes", "review"], text: "We tested twelve pairs of trail shoes on mud, rock and gravel. The winners combine a firm grip with a wide toe box." },
  { key: "postgres", kind: "link", url: "https://example.com/dev/postgres-indexes", title: "Understanding Postgres indexes", summary: "An explanation of B-tree, GIN and BRIN indexes in Postgres and when to use each.", tags: ["database", "postgres", "programming"], text: "A B-tree index serves equality and range queries. A GIN index serves arrays and full-text search. BRIN suits very large tables ordered by time." },
  { key: "react", kind: "link", url: "https://example.com/dev/react-server-components", title: "React server components explained", summary: "How server components render on the server and stream to the browser.", tags: ["react", "javascript", "programming"], text: "Server components never ship their code to the browser. They can read the database directly. Client components handle interaction." },
  { key: "terminal", kind: "image", title: "Terminal error: permission denied", summary: "A screenshot of a terminal showing a permission denied error when running a deploy script.", tags: ["terminal", "error", "programming"], text: "$ ./deploy.sh bash: ./deploy.sh: Permission denied $ chmod +x deploy.sh" },
  { key: "chat", kind: "image", title: "Chat about the weekend hike", summary: "A screenshot of a group chat planning a Saturday hike and who brings lunch.", tags: ["conversation", "hiking", "weekend"], text: "Sam: hike on Saturday? Alex: yes, meet at 8 at the trailhead. Sam: I'll bring sandwiches." },
  { key: "plant", kind: "note", note: "Water the monstera every 10 days, less in winter. Repot in spring.", title: "Watering the monstera", summary: "A reminder to water the monstera every ten days and repot in spring.", tags: ["plants", "home", "gardening"], text: "" },
  { key: "gift", kind: "note", note: "Gift ideas for Maya: a ceramic teapot, a novel by her favourite author, a climbing day pass.", title: "Gift ideas for Maya", summary: "A list of birthday gift ideas: a teapot, a novel and a climbing pass.", tags: ["gifts", "birthday", "ideas"], text: "" },
  { key: "wifi", kind: "note", note: "Guest wifi at the studio: network StudioGuest, password on the fridge.", title: "Studio guest wifi", summary: "Where to find the guest wifi details at the studio.", tags: ["wifi", "studio", "home"], text: "" },
  { key: "mortgage", kind: "link", url: "https://example.org/money/fixed-vs-variable-mortgage", title: "Fixed or variable mortgage?", summary: "A comparison of fixed and variable mortgage rates and when each makes sense.", tags: ["finance", "mortgage", "housing"], text: "A fixed rate protects you from rises. A variable rate is usually cheaper at the start. Consider how long you will stay in the house." },
  { key: "tax", kind: "link", url: "https://example.org/money/self-employed-tax-deadlines", title: "Tax deadlines for the self-employed", summary: "Key dates for filing and paying tax when self-employed.", tags: ["finance", "tax", "deadlines"], text: "File your return by the end of January. Payments on account are due twice a year. Keep receipts for expenses." },
  { key: "camera", kind: "link", url: "https://example.com/photo/beginner-camera-settings", title: "Camera settings for beginners", summary: "Aperture, shutter speed and ISO explained for new photographers.", tags: ["photography", "camera", "beginners"], text: "Aperture controls depth of field. Shutter speed freezes or blurs motion. ISO sets sensitivity to light. Start in aperture priority mode." },
  { key: "sleep", kind: "link", url: "https://example.com/health/better-sleep", title: "Ten habits for better sleep", summary: "Simple habits that improve sleep: a fixed bedtime, less caffeine and a dark room.", tags: ["health", "sleep", "habits"], text: "Go to bed at the same time each night. Avoid caffeine after noon. Keep the bedroom cool and dark. Put the phone away an hour before bed." },
  { key: "meditation", kind: "link", url: "https://example.com/health/breathing-exercise", title: "A five-minute breathing exercise", summary: "A short guided breathing exercise to reduce stress.", tags: ["health", "meditation", "stress"], text: "Breathe in for four counts, hold for four, breathe out for six. Repeat for five minutes." },
  { key: "sinhala", kind: "link", url: "https://example.com/si/kiribath", title: "කිරිබත් හදන හැටි", summary: "අලුත් අවුරුද්දට කිරිබත් හදන සරල ක්‍රමයක්.", tags: ["recipe", "sri lanka", "rice"], text: "සහල් කෝප්ප දෙකක් පොල්කිරි සමඟ තම්බන්න. ලුණු ටිකක් දමන්න. තැටියක දමා කොටු කපන්න." },
  { key: "contract", kind: "image", title: "Rental agreement, page 2", summary: "The second page of a flat rental agreement covering the deposit and notice period.", tags: ["contract", "housing", "rental"], text: "The tenant pays a deposit equal to two months' rent. Either party may end the agreement with one month's notice in writing." },
  { key: "conference", kind: "link", url: "https://example.com/events/devconf-2027", title: "DevConf 2027 schedule", summary: "The talk schedule for a developer conference in March 2027.", tags: ["conference", "events", "programming"], text: "Day one: keynote, databases track, frontend track. Day two: workshops on testing and accessibility." },
  { key: "accessibility", kind: "link", url: "https://example.com/dev/accessible-forms", title: "Building accessible forms", summary: "How to label inputs, report errors and support screen readers in web forms.", tags: ["accessibility", "web", "programming"], text: "Every input needs a visible label. Announce errors with a live region. Never rely on colour alone." },
  { key: "car", kind: "link", url: "https://example.org/cars/first-car-checklist", title: "Checklist for buying a used car", summary: "What to check before buying a second-hand car: service history, tyres and rust.", tags: ["car", "buying", "checklist"], text: "Ask for the service history. Check the tyres and look for rust under the doors. Take a test drive on a motorway." },
  { key: "bike", kind: "link", url: "https://example.org/cycling/fix-a-puncture", title: "How to fix a bike puncture", summary: "Step-by-step instructions for patching an inner tube.", tags: ["cycling", "repair", "bike"], text: "Remove the wheel. Lever the tyre off the rim. Find the hole, roughen the area, apply glue and a patch. Pump to the pressure on the sidewall." },
  { key: "coffee", kind: "link", url: "https://example.com/coffee/pour-over-ratio", title: "The pour-over coffee ratio", summary: "Brewing pour-over coffee with a 1:16 ratio of coffee to water.", tags: ["coffee", "brewing", "recipe"], text: "Use 15 grams of coffee for 250 grams of water at 94 degrees. Bloom for thirty seconds, then pour slowly in circles." },
  { key: "tea", kind: "link", url: "https://example.com/tea/ceylon-black-tea", title: "Brewing Ceylon black tea", summary: "How long to steep Ceylon black tea and at what temperature.", tags: ["tea", "brewing", "sri lanka"], text: "Steep for three to four minutes in water just off the boil. Add milk after steeping if you like." },
  { key: "garden", kind: "link", url: "https://example.org/garden/tomatoes-in-pots", title: "Growing tomatoes in pots", summary: "Choosing pots, soil and feeding for container tomatoes.", tags: ["gardening", "tomatoes", "plants"], text: "Use a pot of at least twenty litres. Feed weekly once flowers appear. Water deeply and regularly to avoid split fruit." },
  { key: "budget", kind: "image", title: "Monthly budget spreadsheet", summary: "A screenshot of a monthly budget with rent, food, transport and savings.", tags: ["finance", "budget", "spreadsheet"], text: "Rent 900 Food 300 Transport 120 Savings 400 Subscriptions 35" },
  { key: "subscriptions", kind: "note", note: "Cancel the streaming trial before 3 January. Music plan renews on the 20th.", title: "Subscriptions to cancel", summary: "A reminder to cancel a streaming trial and check the music plan renewal.", tags: ["subscriptions", "reminder", "finance"], text: "" },
  { key: "dentist", kind: "note", note: "Dentist appointment Tuesday 14:30, bring the insurance card.", title: "Dentist appointment", summary: "A dentist appointment on Tuesday afternoon.", tags: ["health", "appointment", "reminder"], text: "" },
  { key: "passport", kind: "note", note: "Passport renewal: photo, old passport, form and fee. Allow six weeks.", title: "Passport renewal checklist", summary: "What is needed to renew a passport and how long it takes.", tags: ["travel", "passport", "checklist"], text: "" },
  { key: "language", kind: "link", url: "https://example.com/learn/portuguese-phrases", title: "Fifty Portuguese phrases for travellers", summary: "Common Portuguese phrases for ordering food, asking directions and shopping.", tags: ["language", "portuguese", "travel"], text: "Bom dia means good morning. Obrigado means thank you. Onde fica a estação? asks where the station is." },
  { key: "keyboard", kind: "link", url: "https://example.com/gear/mechanical-keyboard-switches", title: "Mechanical keyboard switches compared", summary: "Linear, tactile and clicky switches compared for typing and gaming.", tags: ["keyboard", "hardware", "review"], text: "Linear switches feel smooth. Tactile switches have a bump. Clicky switches add a sound. Typists often prefer tactile." },
  { key: "interview", kind: "link", url: "https://example.com/careers/behavioural-interview-questions", title: "Answering behavioural interview questions", summary: "Using the situation, task, action, result method to answer interview questions.", tags: ["career", "interview", "jobs"], text: "Describe the situation and the task. Explain the action you took. End with the result and what you learned." },
  { key: "salary", kind: "link", url: "https://example.com/careers/negotiating-salary", title: "How to negotiate a salary offer", summary: "Tips for negotiating pay after a job offer.", tags: ["career", "salary", "negotiation"], text: "Research the market rate. Let the employer name a number first. Negotiate the whole package, not just pay." },
  { key: "wedding", kind: "image", title: "Wedding invitation", summary: "An invitation to a wedding on 12 June 2027 at a garden venue, reply by 1 May.", tags: ["invitation", "wedding", "events"], text: "You are invited to the wedding of Priya and Daniel 12 June 2027 Rose Garden Venue RSVP by 1 May" },
  { key: "parking", kind: "image", title: "Parking ticket", summary: "A parking ticket for overstaying in a pay-and-display bay.", tags: ["parking", "fine", "car"], text: "PENALTY NOTICE Contravention: parked beyond paid time Amount 35.00 Pay within 14 days" },
];

/** Queries a person might type, each with the item or items they meant. */
export const corpusQueries: readonly CorpusQuery[] = [
  { q: "sourdough", want: ["sourdough"] },
  { q: "sourd", want: ["sourdough"] },
  { q: "starter feeding", want: ["sourdough"] },
  { q: "bread recipes", want: ["banana", "sourdough"] },
  { q: "pric", want: ["pricing"] },
  { q: "pricing guide", want: ["pricing"] },
  { q: "example.com/blog/pricing-guide", want: ["pricing"] },
  { q: "invoice 4471", want: ["invoice"] },
  { q: "invoi", want: ["invoice"] },
  { q: "northwind", want: ["invoice"] },
  { q: "office chairs", want: ["invoice"] },
  { q: "groceries receipt", want: ["receipt"] },
  { q: "coffee beans", want: ["receipt", "coffee"] },
  { q: "boarding pass lisbon", want: ["flight"] },
  { q: "lisbon", want: ["flight", "hotel"] },
  { q: "hotels", want: ["hotel"] },
  { q: "runs", want: ["running", "shoes"] },
  { q: "jogging plan", want: ["running"] },
  { q: "trail shoe", want: ["shoes"] },
  { q: "postgres gin index", want: ["postgres"] },
  { q: "indexing", want: ["postgres"] },
  { q: "server component", want: ["react"] },
  { q: "permission denied", want: ["terminal"] },
  { q: "chmod", want: ["terminal"] },
  { q: "hike saturday", want: ["chat"] },
  { q: "hiking", want: ["chat"] },
  { q: "monstera", want: ["plant"] },
  { q: "watering plants", want: ["plant", "garden"] },
  { q: "teapot", want: ["gift"] },
  { q: "birthday gifts", want: ["gift"] },
  { q: "wifi password", want: ["wifi"] },
  { q: "mortgages", want: ["mortgage"] },
  { q: "variable rate", want: ["mortgage"] },
  { q: "self employed tax", want: ["tax"] },
  { q: "aperture", want: ["camera"] },
  { q: "photographer", want: ["camera"] },
  { q: "sleeping better", want: ["sleep"] },
  { q: "breathing", want: ["meditation"] },
  { q: "කිරිබත්", want: ["sinhala"] },
  { q: "කිරි", want: ["sinhala"] },
  { q: "deposit notice", want: ["contract"] },
  { q: "devconf", want: ["conference"] },
  { q: "screen readers", want: ["accessibility"] },
  { q: "used car", want: ["car"] },
  { q: "puncture", want: ["bike"] },
  { q: "pour over", want: ["coffee"] },
  { q: "ceylon tea", want: ["tea"] },
  { q: "tomato", want: ["garden"] },
  { q: "budget rent", want: ["budget"] },
  { q: "cancel trial", want: ["subscriptions"] },
  { q: "dentist", want: ["dentist"] },
  { q: "passport renewal", want: ["passport"] },
  { q: "portuguese", want: ["language"] },
  { q: "tactile switches", want: ["keyboard"] },
  { q: "interviewing", want: ["interview"] },
  { q: "negotiate pay", want: ["salary"] },
  { q: "wedding invitation", want: ["wedding"] },
  { q: "penalty", want: ["parking"] },
  { q: "brewing", want: ["coffee", "tea"] },
  { q: "checklists", want: ["car", "passport"] },
];
