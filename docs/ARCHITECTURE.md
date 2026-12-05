# Tuckaway architecture

Status: 5 December 2026. The data model, the access rules, the AI adapter, sign-in, the safe page fetcher, the job queue, the enrichment worker (for text notes, saved links and saved images), the capture endpoint (for a signed-in session or a capture token), capture tokens (the settings screen for creating and revoking them is not built), the home screen (the list of saved items and the add control) and search (one box on home, by keyword and, when an embedding model is set, by meaning) are built and tested. The worker's link step is the only caller of the fetcher, and the home screen's add control is the only caller of capture inside the app. Everything else is design.

Tuckaway is a personal "save it now, find it later" app. You save a link, screenshot or text note in two taps. The app reads and indexes it in the background, and you find it later from vague memory through one search box.

## Design principles

1. **Private by default.** Each person's data is isolated by the database itself, not only by application code.
2. **No lock-in.** The AI provider, the model and the hosting are replaceable settings.
3. **Saving is instant.** All slow work happens in the background.
4. **Built for one user, structured for many.** Every row belongs to a user from day one.

## 1. System overview

```mermaid
flowchart LR
    subgraph Device["Phone or browser"]
        Share["Share sheet (Android)<br/>Shortcut (iPhone)"]
        PWA["Installable web app"]
    end

    subgraph App["App server (stateless)"]
        Capture["Capture endpoint"]
        Search["Search endpoint"]
        Worker["Enrichment worker"]
        Fetcher["Safe page fetcher"]
        Adapter["AI adapter"]
    end

    subgraph Data["Data (per-user isolation)"]
        DB[("Postgres<br/>items, text index,<br/>vector index, job queue")]
        Files[("Private file storage")]
    end

    AI["AI provider<br/>(configurable)"]
    Web["Public web pages"]

    Share --> Capture
    PWA --> Capture
    PWA --> Search
    PWA -- "direct upload,<br/>signed link" --> Files
    Capture --> DB
    Search --> DB
    DB -- "queued jobs" --> Worker
    Worker --> Fetcher --> Web
    Worker --> Adapter --> AI
    Worker --> DB
    Worker --> Files
```

| Part | Responsibility |
|---|---|
| Installable web app | Capture, search and browse. Compresses images on the device before upload. Built so far: sign-in and the home screen, which lists saved items, adds to them and searches them. Item detail and installing are not built. |
| Capture endpoint | Authenticates the request, checks the input, writes one item row and returns immediately. The database queues the job in the same transaction. For an image it first hands out an upload link. |
| Job queue | Lives in Postgres. Holds work until a worker takes it. Retries failed jobs. |
| Enrichment worker | Turns a raw item into a searchable one: fetches the page or reads the screenshot, then stores the title, summary, tags, text and vector. |
| Safe page fetcher | The only component allowed to call arbitrary URLs. Blocks internal addresses. |
| AI adapter | The only component that talks to an AI provider. |
| Search endpoint | Combines keyword and meaning search, scoped to the signed-in user. Built: `POST /api/search`. |
| Postgres | Items, full-text index, vector index, job queue, usage counters. |
| File storage | Original images and thumbnails, private, under a per-user path. |

## 2. Capture and enrichment flow

```mermaid
sequenceDiagram
    participant U as Phone
    participant C as Capture endpoint
    participant S as File storage
    participant D as Postgres
    participant W as Worker
    participant A as AI adapter

    alt Link or note
        U->>C: Save (POST /api/capture)
    else Image
        U->>C: Reserve (POST /api/capture/upload)
        C->>S: Sign an upload link as the user
        C-->>U: Item id and upload link
        U->>S: Upload the image directly with the link
        U->>C: Confirm (POST /api/capture, kind image)
        C->>S: Check the stored size and type
    end
    C->>D: Insert item (status: pending); a trigger queues the job
    C-->>U: Saved (under a second)
    Note over D,W: Background from here on
    D->>W: Job delivered
    alt Link
        W->>W: Fetch page through safe fetcher, extract text
    else Screenshot
        W->>S: Read image
    end
    W->>A: Describe item (title, summary, type, tags, text)
    A-->>W: Structured result, validated against schema
    W->>A: Embed text
    A-->>W: Vector
    W->>D: Store result, mark item ready
```

Rules for this flow:

- **Capture never waits on AI or on the web.** If enrichment fails, the item still exists and can be found by date and by its raw link or note. The capture code makes no network call except to the database and storage, and a test keeps the fetcher, the AI adapter and the worker out of it.
- **Capture is one insert.** The database chooses the status, and a trigger queues the job and counts the capture in the same transaction. An item marked "don't analyze" is saved as ready with no job. Who the owner is depends on how the request was authenticated:
  - **With a session, the insert is made as the signed-in user.** The endpoint uses the user's own session, never the privileged key, and the database sets the owner from the session.
  - **With a capture token, the insert is made by a database function.** `capture_with_token` is given the token's hash and the item, and no user id. It finds the live token, takes the owner from that row and inserts the item in the same transaction, recording which token saved it. Only the privileged key may call it. See "Capture tokens" in section 6.
- **An image is saved in three steps: reserve, upload, confirm.** `POST /api/capture/upload` checks the announced type and size and returns an item id and an upload link; it saves nothing. The device uploads the bytes straight to storage with that link. `POST /api/capture` with kind `image` then looks the file up, checks the size and type that storage recorded, and inserts the item. No item exists until its file does, so a refused or abandoned upload leaves no item. It can leave a file with no item; removing those is planned (USE-28) and not built.
- **The server builds the file path.** It is `<user id>/<item id>.<extension>`: the user id comes from the session or from the token's row in the database, the item id is a checked UUID and the extension follows from the accepted type. A request cannot name a path, a folder or a file. For a session, storage signs the link with the user's own rights and so applies the folder rule. For a token, the link is signed with the privileged key, which the folder rule does not bind, so the token code refuses any path outside the token owner's folder before it calls storage. The database check on `file_path` is the last line for both.
- **An upload link is for one file at one path.** It cannot overwrite a file, so it stops working once that file exists, and it cannot read. The storage service fixes its lifetime at 2 hours. Whoever holds the link before the owner has uploaded can place a file of their own at that path, and the owner's confirm would then save that file if its type matches. This is threat 45, recorded by the team and awaiting the owner's decision.
- **A repeated request is harmless.** A request may carry `id`, a UUID chosen by the client, which becomes the item's id. A repeat with the same `id` gets 200 and the same id, and nothing new is saved. The first save stands even if the repeat says something else: the different content is dropped without an error. The client can tell the two apart only by the status, 201 for a new item and 200 for a repeat. An `id` that belongs to another user's item gets 409 and nothing of that item.
- **Bad input is refused before anything is saved.** The body must be JSON of at most 150,000 bytes with only the listed fields. That is the largest valid request, about 132,500 bytes when every character is written as a JSON escape, with headroom; the size is counted while the body is read. A link must be `http` or `https`, at most 2048 characters, with no username or password; it is stored in the form the URL parser prints. A note must not be blank and is at most 10,000 characters, counted as the database counts them. "Blank" means only white space as JavaScript's `trim` defines it, so a note holding only a zero-width space is accepted and saved. An image must be JPEG, PNG or WebP of at most 10 MB. Every refusal has a fixed code and message that quote nothing from the request.
- **Capture does not look inside an image.** Storage enforces the 10 MB limit on the real bytes, but it believes the announced type. Bytes that are not an image are stored if they are labelled as one. The worker's image step checks the bytes before anything is sent to a model (see below); until its job runs, such a file sits in storage as a pending item.
- **Jobs are safe to run twice.** Three database functions own every change to a job: `claim_jobs`, `complete_enrich_job` and `fail_job`. Each claim hands out a new lock token, and finishing or failing a job requires that token. A worker that lost its lock, or a second call for a finished job, writes nothing.
- **A result is stored all at once.** The description, the vector, the item's status, the usage counters and the job's state change in one transaction, so a crash cannot leave half a result or count usage twice.
- **A job is claimed by one worker only.** Claims lock rows with `FOR UPDATE SKIP LOCKED` and run one at a time. A lock older than 5 minutes belongs to a worker that died, and the job is handed out again.
- **Failed jobs back off and retry.** The wait is about 30 seconds, 2 minutes, 8 minutes and 32 minutes. After five attempts the item is marked failed and shown to the user as failed. A retry button is planned and not built: there is no path yet by which a user can queue a job again. Attempts are counted when a job is claimed, so a job that crashes its worker still runs out.
- **A worker run is short and bounded.** A run is started by a request to `/api/worker/run` that carries the server secret. It stops taking new jobs after 35 seconds and leaves the rest queued for the next run. One job is cut off after 60 seconds and retried later. The cut-off was 40 seconds until images were added: an image job reads a file and then asks a model to write out all the text in the picture, and the adapter asks a second time when the first reply is invalid. No live model has been timed yet, so 60 seconds is an estimate to be checked in the live-model issue. The limits depend on each other and a unit test holds them together: a round starts only when a whole job still fits in the 100-second budget, and the slowest possible last round (35 s + one claim + one job + two database calls = 110 s) ends before the route's 120-second limit, which stays below the 5-minute lock. Every database call the worker makes is given up after 5 seconds, so a database that stops answering cannot hold a run open. Whatever starts the runs (USE-26) must take the 35-second window into account: a run takes new jobs only in its first 35 seconds, and a job that arrives after that waits for the next run.
- **One run works on at most four jobs at once.** `WORKER_RUN_CONCURRENCY` is 2 by default and may be 1 to 4; a larger value is refused as a configuration error. Every job in a round holds its item in memory at the same time, and the ceiling comes from what was measured. The built server uses about 130 MB at rest. An image job on a 10 MB file added about 32 MB while it ran (the file, and the copy that is sent), measured with the fake model; a real provider call also holds the image as base64 text and as a request body, about 13 MB each, which is an estimate and was not measured. A link job on 2 MiB of hostile markup was measured at about 130 MiB of heap (threat 29). Four of the worst case fit in 1 GB, and the default of two fits in 512 MB. The limits counted in the database (`WORKER_GLOBAL_CONCURRENCY`, `WORKER_PER_USER_CONCURRENCY`) may still be 1 to 50, because they span runs and not one server's memory.
- **A job that kills its run is handed out again, up to five times.** No input is known that does this: the files that did (see the next rules) are now refused within milliseconds. If something else brings a run down, its jobs stay locked for 5 minutes and are then claimed again. Attempts are counted at claim time, so the job fails for good after the fifth, but until then it can end up to five runs, and every other job that was in progress in those runs loses an attempt as well. Nothing in the worker recognises such a job. Telling "the last attempt ended without a result" from "still running" needs a change to the queue's tables, which this issue does not make.
- **Only kinds with an enricher are claimed.** Text notes, links and images are handled.
- **A link is fetched once per attempt, then described.** The link step calls the safe fetcher with the address the user saved and the job's stop signal. The page's title, description and text go to the describe job as one piece of text, with the saved address. That address goes to the AI provider exactly as the user saved it, query string included, so a link that carries a token in its address sends the token too. The page's text, as the fetcher returned it, is what is stored for search: text in a model's reply is never stored as page text, and a page with no text stores none. The address a page redirected to is not stored, logged or sent to the model. Link thumbnails are not built.
- **A page that cannot be fetched fails the job with the fetcher's reason code.** The fetcher says whether another try could help. A refused address, an address that is not a web page, a missing page (most 4xx answers) or a bad certificate fails the item at once, with one attempt used. A timeout, a dropped connection, a name that does not resolve, or a 408, 425, 429 or 5xx answer is retried with the usual waits, and the item is marked failed after the fifth attempt. Either way the item is never left pending, keeps its link and note, and its search text still holds them. No model is called for a page that was not fetched.
- **One link job fits its 60 seconds.** The fetch ends within about 12.2 seconds whatever the server does, which leaves the rest for the describe and embed calls. The job's own cut-off stops the fetch too.
- **An image is read from its owner's folder only.** The worker reads files with the privileged key, which no storage rule holds back, so the folder rule is applied in code, twice, before every read: the image step checks the item's `file_path` against the item's owner, and the one module that holds the privileged client (`src/lib/worker/queue.ts`) checks the path against the job's user and asks storage for nothing when it fails. The path must begin with exactly that user's id and may not contain `..`, an empty part, a backslash, a percent escape, a query or a control character. This check in the worker is the defence, not a second line behind the database. The database check on `items.file_path` is weaker: it lets through a path that climbs out of the folder with percent escapes, or with a tab inside the `..`, and both are stopped only here. Tightening the database check is a separate issue. A job reads the one file its item records and nothing else. The rule is one function, `isInOwnFolder` in `src/lib/storage-path.ts`, which belongs to neither the worker nor capture. The capture-token context, the other code that reaches storage with the privileged key, applies the same function with the token owner's id before it signs an upload link or looks a file up, and its tests run the worker's list of refused paths through it.
- **At most 10 MB of a file is ever held.** The file is read as a stream and the read stops when the limit is passed; the size storage reports is not relied on. The whole read is given up after 15 seconds, or when the job is cut off. The check that follows allocates one buffer for the copy, the size of the file plus 64 bytes, whatever the file holds, and refuses a file of more than 65 536 segments or chunks. Measured on four 10 MB files built to be expensive (2.1 million minimal JPEG scans, 2.6 million four-byte JPEG segments, 1.3 million empty WebP `ALPH` chunks, 873 thousand empty PNG `IDAT` chunks): about 10 MB of memory each and under 5 ms, where the same files used to take 100 to 460 MB. The built server with a 256 MB heap limit and four jobs at once worked through those four files and four well-formed 10 MB images in one run; its memory went from 129 MB to 258 MB.
- **The bytes decide whether it is an image.** The label and the file name are ignored. The worker accepts a JPEG, PNG or WebP whose container is whole: it walks the file's segments or chunks from the first byte to the end marker, and refuses a file that is another format, stops early, or does not hold together. This is a check of the container, not a decode: the compressed pixel data is not read, so a file with a sound container and damaged pixels passes here and is rejected by the provider. A JPEG coded in a way no browser reads (lossless, hierarchical, arithmetic-coded, or more than 8 bits) is refused as well. Nothing that fails the check is sent to a model. No image library is used.
- **A picture's declared size is limited.** The check reads the width and height the file declares and refuses a picture with a side longer than 16 384 pixels or with more than 120 million pixels (`too_many_pixels`): no model is called and the job is not tried again. A file of a few hundred bytes can declare a picture of any size, and whoever decodes it pays for that. The numbers are constants (`IMAGE_LIMITS` in `src/lib/worker/enrichers/image-bytes.ts`) and are the team's default. They are not taken from any provider's documentation, and what a real provider accepts or charges for a picture of that size has not been tested. What passes: a photo from a sensor of up to 108 megapixels (12 000 by 9 000; 120 million leaves a little room above it), and a screenshot up to 16 384 pixels long. What is refused: a scrolling screenshot longer than 16 384 pixels, and a 200-megapixel photo. A picture that passes here can still be larger than the provider accepts: the provider's refusal comes back as `ai_error`, which is retried, so such an item fails only after the fifth attempt. Nothing resizes a picture before it is sent; shrinking one needs an image-processing dependency, which this issue did not add. In an extended WebP the canvas is what is held against the limits, and the picture chunk, every animation frame and every frame's picture must fit inside it, or the file is `not_an_image`.
- **The model gets a copy built from a fixed list of parts.** The same walk builds the copy that is sent. A part of the file is carried over only if it is on this list, and a listed part whose length is not what its format defines makes the whole file `not_an_image`:
  - **JPEG:** quantisation tables, Huffman tables, the restart interval, one frame header (baseline, extended or progressive; 1, 3 or 4 components) and the scans with their compressed data. If the file has a JFIF header, a fixed 18-byte one without a thumbnail is written in its place. If it has an Adobe block of the standard 12 bytes, a fixed one is written that keeps one value from it, the colour transform (0, 1 or 2). One value is carried over from EXIF: the orientation (a number from 2 to 8), in a fixed 36-byte block, so that a phone photo does not reach the model sideways. It is read only from an EXIF block that comes before the first table or frame, where it is stored as one SHORT or one LONG.
  - **PNG:** the header, palette, transparency, gamma, sRGB marker and `cICP` colour-coding chunks, the pixel data chunks and the end chunk. Each of the small ones is kept once and only before the pixel data.
  - **WebP:** for a simple file, its one picture chunk. For an extended file, the header (of its flags only "has transparency" and "is animated" are kept), the transparency chunk, the picture chunk, the animation settings and the animation frames. Of a frame, its 16-byte header and the transparency and picture chunks inside it are kept; a chunk of any other name inside a frame is left out.

  Left out, then: EXIF (camera, time, GPS position), XMP, IPTC, comments, thumbnails (in the JFIF header and in JFXX blocks), the multi-picture index, colour profiles in all three formats (with the PNG profile's name), PNG text, time, density, chromaticity, background and significant-bits chunks, animated-PNG chunks, every segment or chunk type that is not listed, repeats of the listed ones, and everything after the end marker. Leaving out the colour profile was chosen over keeping its free-text fields: a picture stored in an unusual colour space reaches the model with shifted colours, and the model only describes the picture. An animated PNG reaches the model as its still picture. Orientation stored in a PNG or WebP EXIF chunk is not carried over.

  The copy is not a re-encoding, and the worker decodes nothing. What sits inside a kept part is carried as it is and is not examined: the compressed data of JPEG scans, of PNG pixel chunks (with any bytes after the end of the compressed stream, and each chunk's checksum) and of WebP picture and transparency chunks; the values in JPEG tables, the PNG palette (including colours no pixel uses) and the transparency chunk; the few fixed-size numbers in kept headers (sizes, restart interval, gamma, animation timing and background); and the single padding byte that follows a WebP chunk of odd length. A file built by hand can carry bytes of its author's choice in those places, and they reach the provider. Finding them means decoding the picture, which needs an image library.

  What the describe job receives for an image is: the fixed instructions, that copy, and the media type found in the bytes. The owner's note is not sent to the describe job. The stored file is not changed: it keeps its metadata until stripping on upload is built with the web app.
- **The text in an image comes from the model's reply.** It is stored for search and, with the title, summary, tags and the owner's note, sent to the embed job. Only an image's text is taken from a reply: for a link or a note, text a model returns is neither stored nor embedded, so search cannot find the item by it. It is untrusted like any reply: it is validated, has U+0000 removed and half surrogate pairs replaced by U+FFFD (the database stores neither), is cut to the column limit and is only ever handled as plain text.
- **An image that cannot be used fails with a fixed code.** A file that is gone (`file_missing`), larger than 10 MB (`file_too_large`), not a whole JPEG, PNG or WebP (`not_an_image`), declared larger than the pixel limit (`too_many_pixels`), or outside its owner's folder (`file_outside_folder`) fails the item at once, with one attempt used: capture saves an item only after its file exists and files cannot be replaced, so another try would find the same. A storage error (including storage answering that the bucket itself is missing, which is a broken deployment and not a missing file) or a read that takes too long (`file_unreadable`, `timeout`) is retried with the usual waits and the item is marked failed after the fifth attempt. A file counts as gone only when storage says so in a way the worker recognises: its error code `NoSuchKey`, or a 404 whose message names the object. Any other answer fails safe, as a storage error: it is retried, and the item fails after the fifth attempt and not at once. Either way the item keeps its file and note, and other jobs in the run are not affected.
- **Images do not pass through the app server.** They go straight to storage, which avoids request size limits and server cost.
- **Items marked "don't analyze" skip the AI steps.** They are stored and searchable only by what the user typed. The switch can be turned on, or the item deleted, while a job is in progress. The worker reads the item when the job starts, again immediately before the describe call (after the page fetch, the file read or any other preparation, which can take many seconds), and again immediately before the embed call. Once the switch is on it sends nothing more and finishes the job with no description; once the item is gone it stops without calling a model. A link whose switch is already on when its job starts is not fetched either; one switched on during the fetch has been fetched, and the page is then dropped. In the same way an image whose switch is already on is not read from storage, and one switched on during the read has been read and is then dropped without being sent. The database reads the switch a last time, under a row lock, when the result is stored, and discards the description and vector if it is on. A call that was already in flight when the switch was turned on cannot be recalled, and neither can a switch turned on in the moment between the worker's read and the call: that content has been sent, but nothing derived from it is kept.

## 3. Data model

```mermaid
erDiagram
    USERS ||--o{ ITEMS : owns
    USERS ||--o{ CAPTURE_TOKENS : owns
    USERS ||--o{ USAGE : accrues
    CAPTURE_TOKENS |o--o{ ITEMS : saved
    ITEMS ||--o| ITEM_CONTENT : has
    ITEMS ||--o{ ITEM_EMBEDDINGS : has
    ITEMS ||--o{ JOBS : triggers

    ITEMS {
        uuid id
        uuid user_id
        text kind "link, image, note"
        text status "pending, ready, failed"
        text source_url
        text file_path
        text user_note
        bool skip_ai "true = don't analyze"
        uuid capture_token_id "token that saved it; null = a session"
        timestamp created_at
    }
    ITEM_CONTENT {
        uuid item_id
        uuid user_id
        text title
        text summary
        text item_type
        text tags
        text extracted_text
        tsvector search_text
    }
    ITEM_EMBEDDINGS {
        uuid item_id
        uuid user_id
        text model
        int dimensions
        vector embedding
    }
    CAPTURE_TOKENS {
        uuid id
        uuid user_id
        text token_hash "SHA-256 in hex; unreadable through the API"
        text label
        timestamp created_at
        timestamp last_used_at
        timestamp revoked_at
    }
    JOBS {
        uuid id
        uuid user_id
        uuid item_id
        text kind
        int attempts
        text status
    }
    USAGE {
        uuid user_id
        date day
        int captures
        bigint ai_input_tokens
        bigint ai_output_tokens
        bigint embedding_tokens
        int search_embeddings "search queries sent to the embedding model"
    }
```

Isolation rules:

- **Every table carries `user_id`.** This includes child tables, so a rule never has to join to find the owner.
- **Child rows reference `(item_id, user_id)` together.** A child row cannot name a different owner than its item, even when written with the privileged key.
- **An item's file must sit in its owner's folder.** A database check enforces this, so an item cannot point at another user's file.
- **Signed-in users get column-level privileges.** They can set an item's link, note and "don't analyze" switch, but never its owner or status. Enrichment results, vectors and usage are read-only to them, and the job queue is unreachable. The one exception is made through a function, not a grant: `record_search_embedding` adds one search and its tokens to the caller's own usage row for the current UTC day, and can do nothing else. The function works the day out from the clock in UTC, so the time zone a caller asks the database API for does not choose the row.
- **Row-level security is on for every table, deny by default.** A policy allows a row only when its `user_id` matches the signed-in user.
- **An item can only name a token of its own owner.** `items` references `(capture_token_id, user_id)` together, so the rule holds even when written with the privileged key. Signed-in users can read the column on their own items and cannot set or change it. Deleting a token keeps its items and clears the column on them; the owner is never touched.
- **A token's hash has a fixed shape and its revocation is write-once.** A check allows only a lowercase hex SHA-256 in `token_hash`, so a plain token cannot be stored by mistake. A trigger keeps `revoked_at` once it is set and uses the database's own time, so neither a session nor the privileged key can bring a revoked token back.
- **The privileged database key is used only by the worker and by the capture-token code.** Worker queries always filter by the job's `user_id`, and the worker's file reads stay inside that user's folder. The token code is two modules: `src/lib/tokens/manage.ts` creates a token for the signed-in user and passes that session's user id; `src/lib/capture/token-context.ts` saves through a database function that derives the owner from the token's hash, and touches storage only at paths inside the folder of the user that the database returned for that hash. A lint rule names these two files; no other file outside the worker may load the key's client.
- **A signed-in user can call exactly two database functions, and neither takes a user or an item as a parameter.** `search_items` runs with the caller's rights, so row-level security applies to every table it reads, and it also filters every table by `auth.uid()` itself. `record_search_embedding` runs with its owner's rights and writes only the row of `auth.uid()`. Signed-out visitors, PUBLIC and the service role cannot run either; the capture-token functions are for the service role only. `tests/db/catalog.test.ts` holds the exact list and fails when a function is added to it without review.
- **No database views without caller-level security.** Views run as their creator by default and would bypass the rules.
- **Files live under a per-user path.** Storage policies apply the same ownership rule as the tables.
- **Automated tests sign in as user A and try to read, change and delete user B's rows and files.** These run on every change and must all fail to access anything.

## 4. Search

Built in USE-20. One database function, `search_items`, does the whole search for the signed-in user.

- **Two signals over the same items:** the full-text columns for words and the stored vectors for meaning.
- **What a word can match.** The title (weight A), the summary and tags (B) and the page or image text (C) of `item_content`; the note (A) and the words of the link (D) of `items`. A link is cut into its runs of letters and digits before indexing, with `https://` and a leading `www.` removed, so "pricing" finds `https://example.com/blog/pricing-guide`. The weights are how the function tells which field matched.
- **How a query becomes terms.** The query is cut to 200 characters and parsed with the English configuration, twice: as typed, and with ASCII punctuation turned into spaces, so that "example.com" also yields "example" and "com". The terms are the lexemes in the order typed, at most 12. Each is matched as a quoted prefix, so "pric" finds "pricing" and "prices". Search operators in the query are plain text. There is no typo tolerance, no stemming for languages other than English, and no match inside a word. Text in other scripts, such as Sinhala, is matched by whole word or word start.
- **Keyword ranking.** Items holding more of the terms come first, then `ts_rank` with length normalisation, then newest. The best 100 go on.
- **Meaning ranking.** When the app passes a query vector, the caller's vectors of the same model and the same size are compared exactly by cosine distance, and the nearest 50 that are at least as similar as the floor (`SEARCH_MIN_SIMILARITY`, default 0.30) go on. A vector that cannot be used (wrong shape, not finite, too large, no model named) is ignored and the keyword half still answers.
- **The similarity floor and the wait for the embedding model were measured with a real model (USE-27, 5 December 2026).** With `openai/text-embedding-3-small` through Vercel AI Gateway, a made-up library of 27 items and 23 queries were used. Paraphrases that share no word with their item scored 0.31 to 0.56. The best item for an unrelated query scored at most 0.24, and 99% of non-matching pairs scored below 0.27. At the floor of 0.30, every English paraphrase found its item and no unrelated query showed a meaning row. Sinhala queries against Sinhala items scored 0.19 to 0.23, inside the noise, so with this model Sinhala is found by its words, not by meaning. The right floor differs between models and must be measured again when the embedding model changes. The query embedding took a median of 0.7 s and at most 1.04 s on a warm server, and up to 1.8 s on the first search after a start. The wait is therefore 2,500 ms.
- **One ranked list.** The two lists are merged by reciprocal rank fusion (k = 60): a place on either list counts and a place on both counts more. The app asks for 51 rows and shows 50, so it knows whether more matched. The function never returns more than 51.
- **Each row says why it matched:** any of title, description (summary or tags), text, note, link, and meaning. The app turns these into one line of words; no excerpt and no highlighting is produced anywhere.
- **Vectors are compared exactly, not approximately, for now.** The embedding model is a setting and models differ in vector size, so the column has no fixed size and no approximate index. An approximate index per model size can be added when one library gets large.
- **Embeddings are optional.** With no embedding model configured, search is keyword-only and the screen is the same.
- **Every table reference is filtered by `user_id`.** Ranking uses `ts_rank` and cosine distance only, which read no statistics over other rows, so another user's data cannot change the caller's results or their order. On a small table the planner may still read other users' rows from disk and discard them by the filter; they are never returned or ranked.
- **What is not found.** An image saved without a note that is pending, failed or marked "don't analyze" has no text at all, and cannot be found by search. The no-matches screen says so.
- **Measured.** With 1,000 items for the caller (200 of them with 20,000 characters of page text, all with 64-number vectors) and 1,000 for another account, the slowest of 20 searches through the endpoint with the fake model took under 100 ms on a developer laptop against the local stack. `tests/db/search-route.test.ts` repeats the measurement and fails at one second. A live embedding model was timed in USE-27 (see above); a hosted database has not been timed.
- **Changing the search text rewrites the table.** The migration replaces the stored `items.search_text` expression, which rewrites `items` under a lock. That is fine while there is no production data; a later change of this kind on a large table needs a different method.
- **Other accounts and response time.** QA timed direct calls with 5,000 rows in another account: over medians of 150 calls there was no per-word difference (2.7 ms against 2.5 to 2.7 ms). That is a measurement at that size, not a guarantee.
- **Query understanding comes later.** A small model call can turn "pricing article from around March" into a text query plus a date filter.

## 5. AI adapter

The adapter is one internal interface with three jobs:

| Job | Input | Output |
|---|---|---|
| Describe | Page text or an image | Title, summary, type, tags and extracted text, as a validated structure |
| Embed | Text | Vector |
| Answer (later) | Question and retrieved items | Answer with references to items |

- **Provider, model, key and endpoint are settings, chosen per job.** Anthropic, OpenAI, Google, Vercel AI Gateway and any OpenAI-compatible endpoint are supported. The last covers other gateways and local models.
- **A built-in `fake` provider needs no key.** It makes no network call and returns a placeholder description and a small vector that depend only on the input. The vector counts the text's words into 64 slots, after replacing five fixed words with a synonym (automobile with car, physician with doctor, film with movie, sofa with couch, purchase with buy), so that tests can show a match on meaning that shares no word. Its embedding model is `embed-v2`; `embed-v1` vectors, made before the synonyms, are not compared with it. It exists for local development and tests. It does not read images: for an image it returns a placeholder text that names the image's type, length and a fingerprint of its bytes. Every stored result records the model that produced it, so fake results are easy to spot.
- **No provider-specific code outside the adapter.** The rest of the app sees only the three jobs. Search uses the embed job alone, through an embedder built from the `AI_EMBED_*` settings only, so it works whether or not the describe job is set up.
- **Every reply is validated against a fixed schema.** An invalid reply is retried once, then the item falls back to minimal metadata and still becomes ready. For a note that is its first line. For a link it is the page's own title (or the first line of its text, or the host of the saved address) and the page's text, with no summary and no tags. For an image it is the first line of the owner's note, or "Saved image" when there is no note, with the type `image` and no summary, tags or text: nothing is known about the picture without the model. The item is ready and is found by date.
- **Each vector records the model that produced it.** Vectors from different models cannot be mixed, so changing the embedding model means re-indexing from the stored text with one command.
- **A comparison script runs a fixed set of sample items through any model.** It reports quality and cost, so a switch is a measured decision.

## 6. Security design

### Trust boundaries

```mermaid
flowchart TB
    subgraph Untrusted["Untrusted input"]
        Pages["Fetched web pages"]
        Images["Uploaded images"]
        Text["Text inside pages and screenshots"]
    end
    subgraph Trusted["Trusted, per user"]
        Session["Signed-in session:<br/>read and write own data"]
        Token["Capture token:<br/>add items only"]
    end
    subgraph Privileged["Privileged"]
        WorkerKey["Privileged key, in the worker:<br/>bypasses row rules,<br/>always scoped by user_id"]
        TokenKey["Privileged key, in the token code:<br/>owner taken from the session<br/>or from the token's hash"]
    end
    Untrusted -->|"treated as data,<br/>never as instructions or code"| Trusted
    Trusted --> Privileged
```

### Threats and measures

| Risk | Measure |
|---|---|
| Another user reads your items | Per-user access rules enforced inside the database for every table and file. Automated cross-account tests on every change. |
| A file link leaks | Storage is private. Images are served through links that expire in minutes. |
| A capture token leaks from the iPhone Shortcut | Tokens can only add items, never read. They are stored hashed and can be revoked per device, at once. A daily ceiling bounds what a leaked token can add, and every item records which token saved it. |
| Account takeover or strangers signing up | Sign-in by one-time email code, with Google as an optional addition and an optional second factor later. No passwords stored. Sign-ups off by default. |
| A saved link makes the server fetch internal addresses (SSRF) | The fetcher allows only `http` and `https` on default ports, refuses internal addresses in every IPv4 and IPv6 form, connects only to the address it checked (so a second DNS answer cannot redirect it), re-checks every redirect, and caps size, time and parsing work. It is the only code that may call an address chosen by a user or a page. The database and AI clients still open their own connections, to addresses fixed in the deployment's settings. |
| Saved page content runs code in the browser (XSS) | Saved content is shown as plain text only. Strict content security policy. Only web links are clickable. |
| Hidden text manipulates the AI (prompt injection) | The describe job has no tools and sees one item at a time. Its output is validated and treated as untrusted text. Ask mode and the Claude connector are read-only. |
| The AI provider keeps or trains on content | The deployer chooses the provider. Per-item "don't analyze" switch. Local models supported. |
| Secrets or vulnerable dependencies in a public repo | Secrets only in deployment settings. Automated secret, dependency and code scanning on every change. |
| Tracking and metadata leaks | No analytics. No item content in logs. The copy of an image that is sent to the AI provider carries no metadata except a JPEG's orientation (built). Stripping location data from the stored file on upload is planned with the web app and not built. Thumbnails stored locally. Outgoing links send no referrer. |
| Abuse or runaway cost | Per-user rate limits and a daily AI budget. |
| Data loss | Scheduled encrypted backups and full export. |

### Sign-in and sessions (built, Phase 1)

- **Sign-in is a one-time code sent by email.** The owner types an email address, receives an 8-digit code that expires in 10 minutes, and types it into the same screen. There is no password and no link to click, so sign-in works inside the installed app on a phone and cannot be used up by a mail scanner that opens links.
- **Accounts are created by the deployer, never by the sign-in screen.** Sign-ups are off. The owner's account is created once with an operator script (`pnpm owner:create`) run from the deployer's terminal. This is the one use of the privileged key outside the running app. It calls only the account-administration API and touches no item tables. It makes the account through an invitation that it confirms at once and never sends, because that is the one path on which the sign-in service stores no password at all.
- **The session lives in cookies that page scripts cannot read.** The app server reads them, and talks to the database as the signed-in user with the public key, so the per-user access rules still apply to everything the app does.
- **A request proxy refreshes the session and turns signed-out visitors away.** It denies by default: every path needs a session unless it is on a short public list. Today that list holds the sign-in page, the worker trigger `/api/worker/run`, which is called by a scheduler and checks its caller's secret itself, and the two capture endpoints, which are called by devices that hold a capture token and no session and which check their caller themselves. An endpoint on the list is matched exactly, and listing it removes the proxy's check for it and nothing else. Other endpoints under `/api/` get a 401 instead of a redirect.
- **The proxy is only the first gate.** Every server action, route handler and data read checks the session again itself. The database rules remain the final barrier.
- **Asking for a code uses no cookies.** The reply to the browser is the same in every case, so the screen cannot be used to learn which addresses have accounts.
- **The sign-in service's other doors are shut where its settings allow.** It has password-reset, change-of-address and set-password calls that the app never uses but anyone can reach. Their emails are replaced by notices with no code and no link, a change of address needs confirmation, and an older session must prove itself before a password change. The emails for confirming an address and for an invitation, which the app never asks for, are notices too, and a phone number cannot be attached to an account. Locally the phone number is refused only because the service has no SMS provider and fails; a designed refusal is part of USE-29. Three gaps remain as open risks awaiting the owner's decision. A session less than a day old can set a password (threat 12; the planned fix is USE-29). Someone who knows the owner's address can keep the owner from starting a new sign-in for as long as they keep asking the service for codes (threat 36); a CAPTCHA on the service or a rate limit in front of it is tracked as USE-31 for Phase 2, and is not designed or built. And whether an address has an account can be learned from the sign-in service's own API, and from how quickly the sign-in screen answers (threat 37).
- **Sign-out ends one browser's session.** Its cookies are cleared and its refresh token stops working. Signing out everywhere is Phase 2.
- **Limits on sign-in emails and code attempts are set in the sign-in service.** Anyone holding the public key can call that service directly, so a limit in the app alone would be bypassed.

### Capture endpoint (built, Phase 1)

- **Two endpoints, one gate.** `POST /api/capture` and `POST /api/capture/upload` each check, in order: who is asking (401), for a session that the request came from the app's own pages (403) and that the page was drawn for the signed-in account (409, see "Every request a page makes names the account" below), that the body is JSON (415), its size (413) and its content (400). The proxy lets every request to these two paths through, so the handlers are the only gate: a request with neither a live capture token nor a valid session gets 401 from the handler. Every 401 has the same body, `{ "error": "unauthorized", "message": ... }`, the shape of every other refusal.
- **Requests from other sites are refused.** A session cookie is sent by the browser whoever wrote the page, so a session request must carry an `Origin` header that names the app's own host, taken from `X-Forwarded-Host` or `Host` as Next.js does for server actions. A request with no `Origin`, or one the browser marks as not same-origin, is refused. Only the host is compared, not the scheme. The JSON-only rule is the second half: a plain HTML form cannot send that content type. The check lives in `src/lib/auth/origin.ts` for later route handlers to reuse.
- **Replies and logs hold no content.** A reply is the item id and "saved", or a fixed error code and message. A log line holds the event, the item id, the kind, the kind of authentication, the outcome and the time taken; the logger drops everything else. Database and storage errors are reduced to a fixed outcome before they can be logged, because Postgres quotes the failing row in its error.
- **Every call to the database and to storage is given up after 5 seconds.** The request then gets the fixed 500 reply `server_error` and one log line, instead of waiting for as long as the service is silent. The storage client takes no cancel signal, so an abandoned storage call is left to end on its own.
- **The capture core does not know how the caller was authenticated.** It takes a context that says who is saving and how to reach the database and storage. There are two: one for a session and one for a capture token.

### Capture tokens (built, Phase 1; the settings screen is not built)

A device that cannot hold a session, such as the iPhone Shortcut, saves with a capture token.

- **Format.** `tka_` followed by 32 random bytes in base64url: 47 characters, 256 random bits. The prefix lets secret scanners recognise one. Guessing is bounded by those 256 bits; there is no lockout and none is needed.
- **Only a hash is stored.** The database holds the lowercase hex SHA-256 of the whole token. A fast hash is enough because the token is random, not a password, and it allows a lookup through the unique index: no secret is compared in application code, and an attacker cannot choose the bits of a digest, so the time a lookup takes says nothing about a token. A signed-out visitor and a signed-in user, the owner included, cannot read the hash column through the database API. The service key can, as it can read everything; it is held by server code only.
- **A token is shown once.** `createToken` in `src/lib/tokens/manage.ts` returns the plain token in its reply and keeps no copy. Nothing can show it again. The same module lists the owner's tokens (label, created, last used, revoked; never the hash) and revokes one. These are server functions that each check the session themselves. The settings screen that calls them is not built; it waits for a design.
- **An owner can have 10 tokens that are not revoked.** Revoked tokens are kept, and nothing limits or removes them.
- **A label is plain, visible text.** 1 to 100 characters, with no control characters (C0, C1, delete), no invisible format characters (soft hyphen, zero-width space, word joiner, byte order mark, tag characters and the like), no direction marks, embeddings, overrides or isolates, and at least one character that is not a space, a filler, a blank pattern or a variation selector. The zero-width joiner and non-joiner (U+200D, U+200C) are allowed in one position only: directly between two visible characters, so not at the start or the end, not beside another one, and not beside a space, a filler or a variation selector. Real text needs them there: Sinhala conjuncts, Persian words and emoji made of joined pictures. The label is shown in the list where the owner chooses a token to revoke, so it must not be able to hide or reorder what is on that line. The rule is in `src/lib/tokens/label.ts` and, as the check `capture_tokens_label_is_plain`, on the table, because the owner may write `label` through the database API; one set of labels is run through both by the tests. The app trims the label first; the database does not. The rule is a list of known invisible and direction-changing characters. It is not a guarantee that every label shows in every font: rare format controls, unassigned and private-use code points and a lone combining mark are still accepted (threat 59). The list is written out by hand because the database's regular expressions have no Unicode category classes (`\p{Cf}` is an error there), so a rule by category could not be the same in the app and in the table. One cost of the joiner rule: an emoji whose joiner follows a variation selector, such as the rainbow flag, is refused.
- **How a request is authenticated.** A request whose `Authorization` header names the `Bearer` scheme, in any case, is a token request and nothing else, whatever follows the word: its cookies are ignored, and a value that is missing, malformed, unknown or revoked gets 401 without falling back to a session. A value that does not have a token's shape is refused before the database is asked. Every other request is a session request and is held to the session rules, the `Origin` check included. That covers a request with no `Authorization` header and one whose header names another scheme: such a header is not the app's and is ignored, because a reverse proxy in front of the app may add HTTP Basic credentials to every request, and that must not stop a signed-in browser from saving. Ignoring it gives the sender nothing: only the cookie counts, and without one the reply is the same 401. A token is accepted in that header only, never in the address or the body. A token request needs no `Origin`: it is sent on purpose by its holder, and there is no cookie for another site to abuse. No cross-origin headers are added.
- **A request with two `Authorization` lines is judged by the first.** Node's HTTP server, which the app runs on, hands on the first line and drops the rest. A good token followed by a bad line saves; a bad Bearer line followed by a good one is refused. A client or proxy that joins two values into one line with a comma sends a Bearer value that is malformed, and is refused. A proxy in front of the app that orders or merges the lines differently changes which one the app sees.
- **The token is checked inside the database, in the same transaction as the insert.** `capture_with_token` selects the live token with a row lock, so a revoke either lands first, and the insert is refused, or waits for it. The lock is the one an update takes: captures with one token run one at a time, each for the length of one insert. The request is first let in by `verify_capture_token`, which returns the owner so the file path can be built; that check is not what guards the insert.
- **A token can add items and do nothing else.** Three things enforce it. Only the capture code may load the modules that read a token. A lint rule (`no-restricted-imports`) refuses the plain case as it is typed: a static import of either module by its usual name. On its own it is not enough. It does not see `import()` or `require()`, a path with a `./` in the middle, or a file outside the capture code that loads `deps.ts` and so reaches the modules through it. `src/lib/capture/token-reach.test.ts` covers those: it resolves every module name written as a string in `src/` to a file, follows the imports, and fails if anything outside `src/lib/capture/` and the two capture routes can reach a token module, however indirectly. A module name that is computed while the app runs is seen by neither; review has to catch that. Then, whatever the imports say, a test sends a valid token to every other route handler and to the database and storage APIs. The token context offers insert, upload link and file lookup only. And the two database functions it calls can only check a token and insert one item. The token is not a database session, so the database API, storage and the sign-in service refuse it as a credential.
- **Revoking takes effect at once.** The next request with the token is refused and saves nothing. One limit: an upload link signed before the revoke still works for up to 2 hours, because the storage service fixes that lifetime. It can create one file at one path in the owner's folder. The revoked token cannot confirm that file, because confirming checks the token again. The file is not tied to the token that reserved it, though: it becomes an item only if the owner's own session, or another live capture token of the owner's, confirms that id. Nobody else can confirm it, and an unconfirmed file is never shown; nothing removes it yet.
- **A daily ceiling on the token path.** A new token capture is refused with 429 once the account has made `CAPTURE_TOKEN_DAILY_CAP` captures that day (default 500), counting captures by token and by session. A signed-in capture is not blocked by it. A repeat of a save that already succeeded (the same id, by the same owner) is answered 200 at the ceiling as it is below it, so a device that did not hear the first reply learns that its item is safe; it saves and costs nothing. It is the one hard limit on what a leaked token can cost; per-token limits and limits for sessions are Phase 2. Four things it does not do:
  - It can be passed. The count is read before the insert without a lock on the counter. Captures with one token run one at a time, so one token cannot pass it; captures made at the same moment with several tokens of one account can pass it by about one save for each token in flight (an owner has at most 10 live tokens), and a session capture is never stopped by it.
  - It does not limit reserving upload links. A token at the ceiling can still be given links and upload files into its owner's folder, up to 10 MB each; it cannot turn them into items.
  - The day is the database's, which is UTC. "Try again tomorrow" in the 429 message means after midnight UTC, not the owner's midnight.
  - The setting is a whole number from 0 to 9999999 in plain digits, with blanks around it ignored. Unset or blank means 500. `0` turns saving with a token off. Anything else, such as `007`, `1e3`, `-1` or a word, is a fault: token captures answer 500 until it is corrected, sessions are unaffected, and one fixed line that names the setting, with neither its value nor anything from the request, is written to the log once per server process.
- **Every item records which token saved it**, in `items.capture_token_id`, so what a leaked token added can be found. Revoking keeps that trace. Deleting a token clears it, so a screen that deletes tokens must offer to delete what the token added first. No screen uses the column yet.
- **Tokens, hashes and the `Authorization` header are never logged.** A log line for a token request says `auth: "token"` and nothing about which token.
- **Nothing starts the worker after a capture yet.** The job waits for the next worker run. Starting a run from the capture route is part of the first deployment issue (USE-26).

### Home screen (built, Phase 1)

- **The list is read with the owner's own session, for each request.** The page and `GET /api/items` each check the session themselves and then read `items` joined to `item_content` through the user's client, so row-level security decides which rows exist. Nothing on this path can load the privileged key. The read is not cached by the app, and the endpoint's reply is marked `private, no-store`: it is one person's data and must show an item the moment after it is saved.
- **Only what a row shows leaves the server.** That is the id, the kind, the status, one line of title text, the host of a saved link, whether the item was analyzed, the time, and for an image a signed link. The title is the enrichment title when there is one, otherwise the link without `https://` or the start of the note, cut to 300 characters. The full note, the summary, the tags, the page text and the file path are not sent to the list.
- **Paging is by a cursor, 30 items at a time.** The cursor is the time and id of the last row shown, so a page costs the same however long the list is, and uses the existing index on owner and time. Items saved at the same moment are ordered by id. The list loads more only when "Show more" is pressed.
- **The cursor is untrusted input and names no user.** It comes back from the browser, so it is put into the database filter only after both parts pass a check. A cursor has one written form, the one the server hands out: the time in UTC with six digits of fraction and a `Z`, then the id in lower case, as in `2026-12-05T09:24:52.464123Z~<id>`. The time must also be a real one: it is read as a date, written out again and compared, so 30 February is refused, and its year must be from 1970 to 2999. Any other text, including another way of writing the same moment, is answered with 400. Should the database still refuse a cursor value as a date or an id, that is told apart by its error code and answered with 400 as well, not 500. Whose rows are read comes from the session alone. `GET /api/items` accepts no other parameter and refuses a request that carries one, so no parameter can name a user or an item.
- **Everything saved is drawn as text.** Titles, notes and addresses come from pages, models and people, and are rendered through React's escaping only: never as markup, a class name, a style or a link. No row is a link yet. One rule, `safeHttpUrl` in `src/lib/items/url.ts`, decides whether a stored address is a plain `http` or `https` address; today it is used to show a link's host and to check image links. A content security policy is planned and not built.
- **An image row loads the stored image through a signed link.** The server asks storage, as the user, for links to the images on the page being sent. A link opens one file for 10 minutes. The browser is given the link and never the file path, loads it with no referrer, and accepts it only if it points at the configured storage service. These are the original stored files, not thumbnails: smaller copies are not built, so a page of images costs their full size to load. They are loaded lazily, after the text.
- **The add control saves through the capture endpoints, from the browser.** It sends the same JSON requests as any other client to `POST /api/capture` and `POST /api/capture/upload`, with an item id chosen in the browser. A server action calling the capture core was the other option. It was not taken because an image has to go from the browser straight to storage in any case, and one path means one set of checks (session, origin, size, schema) and one place to test them. A failed save can be tried again with the same id, which the endpoint answers with the first save.
- **A saved item shows at once.** The browser adds the row itself when the endpoint answers, as pending, or as ready when "don't analyze" is on, and does not read the list again. An image row appears when the upload starts and is removed if the upload fails. A row that later becomes ready or failed shows that on the next load; live updates are not built.
- **An image is redrawn on the device before upload.** The browser decodes the chosen file, draws it at most 2000 pixels on its longest side, and encodes the drawing as WebP, or as JPEG where the browser cannot write WebP. The uploaded file is a new encoding of the drawing, so the original's metadata blocks (location, time, camera details) are not carried over and do not leave the device. It is not pixels alone: the browser's encoder may add blocks of its own, and in Chrome the stored WebP carries an ICC colour profile (456 bytes in the case QA measured), which describes the colour space and nothing about the photo. The profile is not stripped. That the original's metadata is gone has been verified by hand in Chrome only; other browsers' encoders have not been checked. The original file is never uploaded, also when it is already small. This happens in the home screen's add control only: the capture endpoint itself does not look inside or change an image, so another client of the endpoint must do the same or it uploads the file as it is.
- **The upload goes only to the configured storage service.** The browser uses the upload link from the server only if it points there.
- **Nothing of one account stays in the page for the next.** The signed-in area and the sign-in page each have their own root layout (`src/app/(app)/layout.tsx`, `src/app/sign-in/layout.tsx`, sharing the shell in `src/app/document.tsx`), and there is no layout above them. Next.js loads a new document when a navigation crosses root layouts, so signing out, completing sign-in, and being sent to sign-in by an expired session each discard the whole client tree and the router's cache: rows, drafts, signed image links. This was chosen over navigating with `window.location` from the client because it needs no script to run, covers every redirect between the two areas including ones added later, and keeps the sign-in and sign-out actions as they were. Next.js otherwise keeps a left page alive and hidden, with its state, when Cache Components is on. Do not add `src/app/layout.tsx`: it would make these in-page navigations again.
- **Client state is also keyed to the account.** The server sends the signed-in user's id with the first page. The list is keyed by it, and the state above the page (rows saved in this visit, the draft in the add sheet, also a draft kept after the sheet was closed) is emptied when a list for another id arrives; a save still in flight for the earlier account is dropped when it lands. This covers a change of account inside one tab, should a navigation between accounts ever be in-page again. It does not cover a second tab, which is what the next rule is for. The rules are pure functions in `src/lib/items/list-state.ts` and `src/lib/save/state.ts`.
- **Every request a page makes names the account the page was drawn for.** Two tabs share one session cookie, so a tab drawn for one account can find itself sending requests as another after a sign-out and sign-in elsewhere. `GET /api/items`, `POST /api/capture`, `POST /api/capture/upload` and `GET /api/session` therefore carry the header `X-Tuckaway-Account` with the id the server gave the page. Each handler, after it has checked the session and the request's origin, compares the header with the session's user and answers 409 `account_changed`, `private, no-store`, before it reads or writes anything when they differ. The header is not a credential and grants nothing: it is only ever compared with the session's own user, so it can turn a request into a refusal and nothing else, and naming another account returns that refusal and never that account's data. A request without the header is served as before, which is how a capture token client and any other program call these endpoints; on capture the check applies to session requests only. A request with a capture token is never subject to it, because the token names its own account: with the header, whatever it names, such a request is answered exactly as without it and saves for the token's owner. The list reply also carries `owner`, and the browser uses no row from a reply whose owner is not the page's. The check and the fixed reply are in `src/lib/auth/page-account.ts`.
- **A page that is told the account changed shows nothing saved.** On `account_changed`, or a list reply for another owner, the list and the rows saved in this visit are taken down and replaced by a notice with one action, which loads the document again. A save that is refused this way stores nothing: the sheet stays open with its draft and says to copy the text and reload. The first page the server sent is no longer drawn, but it remains in the page's memory and in the script data the document was delivered with until that reload.
- **Other tabs are told when the session changes.** The sign-in page (where signing out lands) and a freshly loaded home page (where signing in ends) each post a bare `session-changed` message on a same-origin `BroadcastChannel`. It carries no account, address or item. A tab showing items that hears it asks `GET /api/session`, which answers 204, 409 or 401 with no data, and loads its document again unless the answer is 204: a signed-out browser gets the sign-in page, another account gets its own home. The same check runs when a tab comes back to the front and when the browser restores a page from its back/forward cache. Nothing polls. Between the change and the check completing, the tab still shows the earlier account's rows, and with no usable answer (offline) it keeps them until the next check; in that time the server still refuses whatever the tab sends.
- **A save or a page load says why it failed.** The browser tells apart: not signed in (401 from the app), the account changed (409 `account_changed`), a refusal the same request would get again (400, 413 and other 4xx), a refusal another try can get past (409, 429, and a 401 or 403 from storage for an upload link), a server failure (5xx) and no usable answer. Each has its own words on screen, and only the last blames the connection.
- **An unknown address gets a page with a way home.** There is no layout above the two root layouts, so a not-found page cannot come from one. A catch-all route in the signed-in area answers every address no other route does with that area's not-found page, top bar included; the proxy has already sent a signed-out visitor to sign-in. `src/app/global-not-found.tsx`, built on the shared shell so it has the language, fonts and styles, is what Next.js uses when no root layout applies; it needs the `experimental.globalNotFound` setting in `next.config.ts`, which Next.js documents for apps with several root layouts. With the catch-all in place no request was seen to reach it in a production build: it is the fallback should the catch-all be removed. Neither page reads or shows anything saved. One wart: the proxy does not gate `/_next/static/`, so an unknown address under it is answered by the catch-all for a signed-out visitor too, who then sees the signed-in area's top bar around the not-found page. It holds no data, and its Save is refused with 401. The catch-all also answers unknown `/api/...` addresses, with the HTML page for a signed-in request.
- **A cursor the database refuses is logged.** That path means the cursor check let through a value it should not have. It writes one fixed line with no content, `{"source":"items","event":"list","outcome":"cursor_refused_by_database"}`, and answers 400.

### Search endpoint (built, Phase 1)

- **One endpoint, `POST /api/search`, with the body `{ "q": "..." }`.** The query is in the body so that it is never in an address, a referrer or an access log. The route offers no other method. It checks, in order: the session (401, the same body as every other refusal), that the request came from the app's own pages (403), the page's account header (409 `account_changed`), that the body is JSON (415), its size (413, at most 4,096 bytes) and its content (400). Unknown fields are refused, so no field can name a user, an item, a model or a limit.
- **The query is cleaned, not interpreted.** It must be text of 1 to 200 characters after control characters become spaces and the ends are trimmed, with no U+0000 and no half surrogate pair. Nothing in it is an operator.
- **A capture token cannot search.** `/api/search` is not on the proxy's public list, and the handler accepts a session only: a request with a `Bearer` token is refused with 401 by the proxy and by the route. A test sends a live token both ways.
- **Search runs as the signed-in user.** The handler calls `search_items` and `record_search_embedding` through the user's own client. Nothing on this path can load the privileged key; a test deletes the key from the environment and a boundary test refuses the import.
- **The meaning half is optional and never fails a search.** With no embedding model set, no provider is called and no counter is read. With one set, the handler reads `usage.search_embeddings` for the user and the current UTC day, the same day the counting function writes; below the daily cap (`SEARCH_DAILY_EMBED_CAP`, default 1,000; 0 turns it off) it embeds the query once, with retries off and a deadline (`SEARCH_EMBED_TIMEOUT_MS`, default 2,500), and passes the vector to the search. A provider error, a timeout, a vector that cannot be used, a counter that cannot be read, the cap being reached, or wrong `AI_EMBED_*` or `SEARCH_*` settings all end the same way: keyword results, the same reply shape, and nothing on screen. Only the log line's `embed` code differs. If the search with a vector fails, it is run once more without one.
- **Each query sent to the provider is counted, by the user's own call.** After the provider was called, also when it failed or timed out, the handler calls `record_search_embedding` with the token count (0 to 10,000). A call that missed the deadline is not stopped there, because the provider bills it anyway: it is left to finish, for at most 10 seconds from its start, and is counted once when it ends, with the tokens the provider reports (0 if it failed or was stopped). That count runs after the reply when it has to, through Next.js `after`, so the reply never waits for it. A user can call that function directly and raise their own count, which only brings their own cap closer; they cannot lower it and cannot touch another user's.
- **The reply is rows for a list and nothing else:** the home list's row shape, where the title came from, which fields matched and whether meaning did, `more`, and `owner`. No score, no excerpt, no file path, no more of a note than a title shows. Every reply the handler writes, of any status, is marked `private, no-store`. The route has a `POST` handler only, so the 405 that answers any other method is written by the framework and has no body. For `GET` and `HEAD` it has no `Cache-Control` header; for other methods the proxy adds `private, no-store`, as it does to every reply to a request that is not `GET` or `HEAD`. The browser uses no row from a reply whose owner is not the page's.
- **The log holds codes and numbers.** One line per request: the outcome, the `embed` code, whether the count was written, the number of rows and the time taken. A call that missed the deadline adds a second line, outcome `late_count`, when it is counted. The logger drops every other field. The query, its length, its terms, the user and provider errors are never logged; a provider error is dropped without being read, because it can quote the request.
- **Every call is given up.** The counter read after 2 seconds, each database call after 5, the embedding after its deadline (and a call that missed it, 10 seconds after it started). A failed keyword search is the only path to a 500, with the fixed body `server_error`.
- **In the browser the search is state in memory, per account.** The box searches 400 ms after typing stops, from two characters, and on Enter from one; a newer search aborts the earlier request, and an answer to a query no longer in the box is dropped. The query is not put in the address, in history or in storage. The state is keyed to the account the page was drawn for and is not used for another; `account_changed` takes the box and the results down with the list. The rules are pure functions in `src/lib/search/state.ts`.
- **When a model is set, each pause in typing sends the text typed so far to the embedding provider.** This, the silent fallback at the cap, the lack of typo tolerance and a user raising their own counter are open questions for the owner; see the threat model.

### Safe page fetcher

`src/lib/fetcher/` exports `fetchPage(url, { signal? })`. It is the only path from the server to an address that a user or a page chose.

- **What it returns.** On success: the final address, the kind (`html` or `text`), a title, a description, the readable text, whether the body was cut, and the number of redirects. On failure: a reason from a fixed list and whether a retry could help. A failure holds no address, header or page content, so the reason is safe to log. The fetcher itself logs nothing and never throws for a bad address or response.
- **Per hop.** Check the address (scheme, no credentials, default port, no internal host names), resolve the name once, refuse if any answer is not a public address, connect to the checked address without a second lookup, then either follow the redirect from the top or read the body.
- **Limits.** Addresses up to 2048 characters. Five redirects. Ten seconds for DNS, connecting, redirects and the body read together. 2 MiB of body, counted after decompression, then cut. Output capped at 200 000 characters of text, 500 of title and 1000 of description, which fit the `item_content` columns.
- **Parsing limits.** Parsing is synchronous, so the deadline cannot interrupt it, and hostile markup can cost far more than its size suggests. The parser is fed in small pieces and stopped after 100 000 nodes or 2 seconds; the page is then returned as far as it got, marked as cut. The 2 seconds are counted on the clock, not as time spent parsing, so on a busy server a large, ordinary page can be cut early; it is marked as cut like any other. It pauses about every 25 ms so the deadline and the caller's abort are still noticed. The worst case for one call is therefore about 12.2 seconds: the 10-second deadline, the 2 seconds of parsing, and the slices in between. Measured on 2 MiB of the worst markup found: 2.0 s of parsing and about 130 MiB of heap, against about 510 MiB with no node limit. The function that runs the worker should have at least 512 MB of memory. An image job adds little to that: it holds the file, the copy without metadata and the provider client's encoded request, a few times 10 MB at most per job.
- **Content.** Only `text/html`, `application/xhtml+xml` and `text/plain`, decided from the header before the body is read. The page is parsed, never run. Scripts, styles, elements marked `hidden` or `aria-hidden`, and page furniture are dropped. Text hidden with a style sheet is not detected and is kept. Control characters and bidirectional override characters are removed. The output is plain text and is still untrusted input.
- **Redirects from `https` to `http` are followed.** Many sites do this, and refusing would lose them. The target gets every check again. The cost is that the final hop can be read or changed on the network, which matters little here: the fetcher sends no secrets, and the page is untrusted input either way.
- **Stopping.** The caller's signal is honoured at every stage and reports `aborted`. The fetcher's own deadline reports `timeout`. Nothing partial is returned in either case.
- **The only path to an arbitrary address.** ESLint refuses Node's network modules (`http`, `https`, `http2`, `net`, `tls`, `dns`, `dgram`) and `undici` anywhere under `src/` outside the fetcher. It catches a static import; a dynamic `import()` or `require()` whose argument holds one of those names as a whole string, also behind a cast, brackets or a condition; `createRequire`, whether taken by a static import of `node:module` or through `import()` or `require()` of it; and `process.getBuiltinModule`, also written as `process["getBuiltinModule"]`. It does not catch: a module name built at run time (joined from parts or held in a variable); `require` under another name, as in `const r = require; r("node:http")` or `module.require("node:http")`; `getBuiltinModule` reached by a computed name; or the global `fetch`, which the database and AI clients also use. So these stay review rules, and QA searches for them on each pull request: a `fetch(` outside the fetcher must have a fixed first-party target, no code may build a module name to import, and no code may call `require` or `getBuiltinModule` other than by its plain name. The rule also has a known false positive: a whole string equal to a module name anywhere inside an `import()` or `require()` argument is refused, even when it is not the module being loaded.
- **Runtime.** The fetcher needs the Node runtime, so the route that runs the worker must not use the edge runtime. Do not enable `NODE_USE_ENV_PROXY` for the worker: a proxy would make the address check meaningless.

### What the project promises

- **Self-deployed copy:** the data lives in the deployer's own accounts. The project has no access and collects no telemetry.
- **Hosted version, if it exists later:** users are protected from each other and from outsiders by design. The service must still process content to tag and search it, so it cannot promise that the operator is unable to read searchable items.
- **Sensitive items:** an optional vault encrypted on the device, never sent to AI and not searchable by content.

## 7. Deployment and scaling

Default deployment, free at personal scale:

| Part | Default | Replaceable with |
|---|---|---|
| App server | Next.js on Vercel | Any Node host or a container |
| Database | Supabase Postgres with pgvector | Any Postgres with pgvector |
| File storage | Supabase Storage | Any S3-compatible storage |
| Sign-in | Supabase Auth | Any standard sign-in provider |
| AI | Claude Haiku 5.5 | Any provider the adapter supports |

Design choices that keep growth to configuration changes:

- **Stateless app server.** Any number of instances can run side by side.
- **Queue with per-user and global concurrency caps.** A large import by one user cannot starve others or exceed provider rate limits. Built: `claim_jobs` enforces both caps, which are settings (`WORKER_GLOBAL_CONCURRENCY`, `WORKER_PER_USER_CONCURRENCY`).
- **Claiming takes turns between users.** Every job records when it was last claimed. When jobs are chosen, each user's oldest due job comes before anyone's second; among jobs at the same place in their owners' queues, the user who was served longest ago goes first, and a user who has never been served goes before all. A newcomer's first job is therefore in the next claim that has room, however large another user's backlog is. This orders who goes next; it does not reserve capacity, so when the global cap is full of running jobs everyone waits.
- **Per-user query scope.** Tables can later be split by user without changing queries.
- **Usage metering.** AI tokens and storage are counted per user, which gives quotas now and billing later.

| Stage | Users | Changes |
|---|---|---|
| 1 | The owner | Free plans. |
| 2 | Early users | Paid plans. Quotas switched on. |
| 3 | Thousands | Split the large tables by user, add a read replica, move workers to a dedicated service. |

## 8. Decision log

| Decision | Choice | Reason |
|---|---|---|
| License | AGPL-3.0 | Anyone running a modified version as a service must publish their changes. |
| Capture on iPhone | Shortcut calling the capture endpoint | Safari does not let a web app appear in the share sheet. |
| Queue location | Inside Postgres | One fewer service, and portable to any Postgres. |
| Vector search | pgvector in the same database | Keyword and meaning search in one query, with the same access rules. |
| Vector index | None yet; exact search per user | Keeps the embedding model swappable. Revisit when a single library is large. |
| Where search runs | One database function with the caller's rights, called through the user's own session (built, Phase 1) | Both signals and the merge happen in one round trip, and row-level security decides what it can read. The service key is not involved. |
| Merging keyword and meaning results | Reciprocal rank fusion, k = 60 (built, Phase 1) | Text rank and cosine similarity are not on one scale. Places are. |
| Search request | `POST` with the query in a JSON body (built, Phase 1) | A query in an address reaches logs, history and referrers. |
| Counting search embeddings | A narrow function that adds to the caller's own usage row (built, Phase 1) | Users have no write access to usage, and search does not hold the service key. The function takes no user and can only add. |
| Meaning search failing | Keyword results, silently (built, Phase 1; the silence is an open question for the owner) | A search that half works is better than an error, and the screen never hints at a model. |
| Job creation | A database trigger on item insert | The item and its job are saved together or not at all, whichever path created the item. |
| Job claiming | Database functions with `FOR UPDATE SKIP LOCKED` and a lock token | Two workers never take the same job, a stale worker cannot write, and the final write is one transaction. Plain Postgres, so still portable. |
| Worker trigger | A route protected by a server secret; the scheduler is chosen in the first deployment issue (USE-26) | No always-on server. Any scheduler that can send one header can start a run. |
| Local AI | A built-in fake provider | The app and its tests run with no AI key and no network. |
| Image uploads | Direct to storage with signed links | Avoids server request limits and cost. |
| Checking and cleaning images | The worker's own walk of the JPEG, PNG and WebP containers, no image library (built, Phase 1) | Enough to refuse files that are not whole images and to leave metadata out of what a model receives, with no new dependency and no decoder running on untrusted bytes in the worker. It does not decode, resize or re-encode. |
| Worker file reads | Through the one module that holds the privileged client, confined in code to the job owner's folder (built, Phase 1) | The privileged key is not held back by storage rules, so the rule is applied where the key is. |
| Job cut-off | 60 seconds for every kind of job | An image job needs longer than a note or a link. One limit keeps the run's time arithmetic simple; it is an estimate until a live model is timed. |
| Image capture | Reserve, upload, confirm; the item is inserted only after the file is in storage (built, Phase 1) | An item never exists without its file, the worker needs no "file not there yet" path, and a refused upload saves nothing. One flow serves the web app and, later, devices with a capture token. |
| Capture idempotency | A client-chosen item id (built, Phase 1) | A retry, a double tap or a later offline queue cannot save an item twice. Needs no new column or table. |
| Capture and the privileged key | A signed-in capture writes as the signed-in user (built, Phase 1) | The database rules, not the endpoint's own care, decide what a capture may write. |
| Token check | Inside the database, in the same transaction as the insert (built, Phase 1) | The code on the token path never names a `user_id` for an insert, and a revoke cannot be missed between the check and the insert. Checking in application code and then inserting with the privileged key would leave that gap. |
| Token format | `tka_` plus 256 random bits, stored as SHA-256 (built, Phase 1) | A slow password hash adds nothing to a random token, costs time on every capture and prevents an indexed lookup. |
| Token row lock | The lock an update takes, not a shared lock (built, Phase 1) | Two captures holding a shared lock on the token row would deadlock when both went on to write `last_used_at`. |
| Items saved with a token record which token | `items.capture_token_id`, cleared when the token is deleted (built, Phase 1; no screen uses it yet) | After a leak the owner can find what the token added. |
| Daily ceiling for tokens | 500 captures a day per account on the token path, as a setting (built, Phase 1) | A leaked token is the one place where no limit means unbounded AI spend. Reuses the usage counter; no new table. |
| Saving from the home screen | The browser calls the capture endpoints; no server action (built, Phase 1) | An image must go from the browser to storage directly, so the browser already speaks to the endpoints. One path keeps the checks and their tests in one place. |
| Leaving no account data in the page after sign-out or sign-in | Two root layouts, so the browser loads a new document between the sign-in page and the signed-in area; client state keyed to the user id as a second barrier (built, Phase 1) | Next.js keeps a left page alive with its state, and a server action's redirect is an in-page navigation. Separate root layouts make the framework itself do a full load, with no client script and for every redirect between the two areas. |
| A tab whose session became another account's | The page names its account in a request header and the server refuses a mismatch; other tabs are told through a `BroadcastChannel` and check with the server (built, Phase 1) | The cookie alone decides who a request acts as, and it is shared by every tab. Only the page knows which account it is showing, so the page has to say and the server has to compare. A header keeps the strict capture body, which token clients share, unchanged. A broadcast with a server check needs no polling and puts no account data in the message. |
| Home list paging | A cursor of time and id, 30 per page, loaded by a button (built, Phase 1) | Each page is one indexed read whatever the size of the list, and the page never moves on its own. |
| Home list caching | None; read per request with the owner's session (built, Phase 1) | Private data that must be current. A cached copy would have to be keyed and cleared per user, for no gain at this size. |
| Image shrinking | In the browser, by redrawing on a canvas (built, Phase 1) | Needs no dependency, and encoding the drawing again drops all metadata, location included. |
| AI integration | One adapter, provider as a setting | No lock-in to a vendor or model. |
| Sign-in method | One-time email code (built, Phase 1) | Works inside the installed app, needs no redirect address, and survives mail scanners that open links. A magic link opens in the browser instead of the installed app. |
| Session storage | Cookies set by the app server, unreadable by page scripts (built, Phase 1) | Server rendering needs the session, and script in a page cannot steal it. The browser holds no database client. |
| Route protection | Deny by default in the request proxy, plus a check next to every data access (built, Phase 1) | A new page is protected without anyone remembering to protect it. The proxy alone is not trusted. |
| First account | Operator script using the account-administration API (built, Phase 1) | Sign-ups stay off from the first minute, and no password is ever set. |
| Page fetching | Node built-in HTTP with the connection pinned to the checked address, not `fetch` | `fetch` resolves the name again when it connects, which allows DNS rebinding. Pinning with `fetch` would need another dependency. |
| Redirects from `https` to `http` | Followed | Common on real sites. Every hop is checked again, no secrets are sent, and the page is untrusted either way. |
| HTML parsing | `parse5`, text only, no reader-mode library | Reads broken markup the way a browser does, in pure JavaScript with one small dependency. A browser-like DOM with a readability library is too heavy for a serverless function. |
| Chat features | None | Out of scope by decision. |
| Relationship to similar tools | Independent design | Built only from this project's requirements. |
