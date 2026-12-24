# AGENTS.md

Instructions for AI coding agents working in **esbot**. For setup, env variables and bot commands, see [README.md](README.md).

## Project context

esbot is one of three repositories that form a single system:

- **esbot** (this one): scraper and event processing pipeline. Writes to MongoDB.
- [esbot-webhook](https://github.com/AndLD/esbot-webhook) ([AGENTS.md](https://github.com/AndLD/esbot-webhook/blob/main/AGENTS.md)): public HTTP gateway. Reads the `events` collection that esbot writes.
- [proxy-server](https://github.com/AndLD/proxy-server) ([AGENTS.md](https://github.com/AndLD/proxy-server/blob/main/AGENTS.md)): called by esbot for AXS and SeatGeek.

The whole architecture is in [docs/architecture.png](docs/architecture.png). There is no shared package, so contracts between repositories are kept in sync by hand. See [Contracts](#contracts-with-the-other-repositories).

## Commands

```bash
npm ci                          # install
npx tsc --noEmit                # type check, the main safety check
npx jest utils/utils.test.ts    # run one test file
npm run format                  # Prettier on the whole repository
```

- Do not start the app (`npm run dev`, `npm run prod`) or the `run:*` and `analyze:*` scripts just to check a change. They use the real MongoDB, Telegram, OpenAI and websites from `.env.<NODE_ENV>`.
- `npm test` compiles to `ts-built/` first, then runs every suite. `services/imageOcr.real.integration.test.ts` calls the real Google Vision API. Prefer running single files.
- Integration tests use `mongodb-memory-server`, which may download a MongoDB binary on first run.
- **Some unit tests fail on `main`** (checked in December 2026): `aiBatches.test.ts`, `telegram.test.ts`, `csDuplicationCheck.test.ts`, `imageOcr.test.ts` and `websites/utils.test.ts`. Compare with `main` before you decide that your change broke them.

## Code map

| Path | Purpose |
| --- | --- |
| `index.ts` | Startup order. Loads `.env.<NODE_ENV>` before other imports |
| `services/websites/index.ts` | Parses enabled websites, one `parseXXX` function per site |
| `services/websites/utils.ts` | Shared parsing engine: paging, retries, filters, duplicates, saving, initial statuses |
| `services/websites/<site>.ts` | Request and mapping for one site |
| `services/cron.ts` | Parsing schedule (every 3 hours, `Europe/Kiev`) |
| `services/csDuplicationCheck.ts` | Cross-site duplicate check (CSDC) |
| `services/imageValidation.ts` | Image checks |
| `services/imageOcr.ts`, `services/ocr/` | OCR worker and engines. Google Vision is used. PaddleOCR (`paddleocr-api/`) is an alternative that is not connected |
| `services/ai/aiQueue.ts` | AI tags, one request per event |
| `services/ai/aiBatches.ts` | AI tags through the OpenAI Batch API, and handling of AI results for both modes |
| `services/events.ts` | All queries to the `events` collection, and rebuilding of `BUILD` events |
| `services/events/utils.ts` | `addEventsToAllQueues`, the step that moves events to the AI and Telegram queues |
| `services/telegram/index.ts` | Posting queue: rate limits, retries, splitting of long messages |
| `services/telegram/getSetupTelegramBot.ts` | All bot commands |
| `services/json.ts` | Reads and writes `static/data.json` (enabled sites, dates, cookies, headers) |
| `services/puppeteer.ts` | One shared browser |
| `utils/utils.ts` | `Utils` helpers, tag taxonomy, tag rules, AI prompts, message building |
| `utils/constants.ts` | Env flags, websites, limits |
| `utils/interfaces/` | Types for events, AI, Telegram and each website's API |

## Event lifecycle

Four independent status fields drive everything: `status`, `duplicationStatus`, `imageValidationStatus` and `imageOcrStatus` (enums in `utils/interfaces/events.ts`).

- Initial values are set in `getEventRecordBodies` in `services/websites/utils.ts`.
- `EVENT_STATUS.AI_TAGS_GENERATION` is stored as `'PROCESSING'`. The names differ, so search for both.
- An event reaches the AI queue only if it passes `filterAiTagsGenerationQueueCandidates`, and the Telegram queue only if it passes `filterTelegramQueueCandidates` (both in `utils/utils.ts`).
- Order matters: CSDC, then image validation, then OCR, then AI. Each worker selects events by the statuses that the previous one sets.
- A new status or transition must be handled in the filters above, in the `get_status` and `getstat` commands, and in the esbot-webhook query.
- `tests/event-lifecycle.integration.test.ts` covers the whole path.

## Tags

- A tag is lowercase, has no spaces or punctuation, and starts with `#`. Always create tags with `Utils.escapeTags`.
- The taxonomy is category → subcategory → trigger words, in `utils/utils.ts`. Searchable categories: Concerts, Party, Festivals, Sport, Theater, Art, Family. Business, Religion, Dating and Film are recognized but not used for search.
- `TAG_RULES` adds or removes tags based on other tags. `Utils.refineTags` applies them.
- `#more` is a system tag that means the category is known but the subcategory is not.
- AI prompts include the taxonomy, so a change to it also changes AI results.

## Contracts with the other repositories

Check the other side whenever you change one of these:

| Contract | Here | Other side |
| --- | --- | --- |
| Event document and status enums | `utils/interfaces/events.ts` | The same file in esbot-webhook. Keep them identical |
| Tag format | `Utils.escapeTags` | `Utils.escapeTags` in esbot-webhook. If they differ, search finds nothing |
| Message templates | `event.messageBuild` with `{{WEBHOOKBASEURL}}`, `{{EVENTID}}`, `{{CONTACTID}}` | `Utils.fillMessageTemplate` in esbot-webhook |
| Redirect links | `Utils.getRedirectUrlTemplate` | `GET /event` in esbot-webhook |
| Proxy calls | `services/proxy.ts`, `axs.ts`, `seatgeek.ts` | `/api` routes and `x-*` headers in proxy-server |
| Collection names | `COLLECTION` in `utils/constants.ts` | esbot-webhook and the Appsmith admin |

## Adding a website

1. Add it to `WEBSITES`, `WEBSITES_API` and `WEBSITES_ORIGINALITY_ORDER` in `utils/constants.ts`.
2. Describe its API in `utils/interfaces/websites/<site>.ts`.
3. Create `services/websites/<site>.ts` with `mapEvent` and `parse<SITE>`. Use `websiteServiceUtils.getInitialQueryContext` and `websiteServiceUtils.parseWebsite`. `seatgeek.ts` is a good example.
4. Add a `case` in `services/websites/index.ts`.
5. Add the site to `WEBSITES` in esbot-webhook.

`startDate` must be UTC ISO, because CSDC compares its first 19 characters between sites. Fill the tag fields with `Utils.getAllTagFields`.

## Conventions

- TypeScript, strict mode, CommonJS. Prettier: 4 spaces, no semicolons, single quotes, no trailing commas, width 100.
- A service is a module that exports one object, for example `export const eventsService = { ... }`. Private functions start with `_`.
- Inside a module, call exported functions through that object (`eventsService.getEventsByIds()`) where the file already does so. Tests mock them this way.
- Log with `getLogger('services/<name>')`, not `console.log`. `aiBatches.ts` uses `getLoggerJson` with a `traceId`.
- Update many events with `dbService.bulkWrite`, not in a loop of single updates.
- Long waits during parsing must use `websiteServiceUtils.interruptibleParsingSleep`, so that `stop_parsing` works.
- `getSetupTelegramBot.ts` gets services as arguments to avoid circular imports. Do not import them there directly (type imports are fine).
- Commit messages mostly follow `fix: ...`, `feat: ...`, `chore: ...`.

## Pitfalls

- **Workers do not start by themselves.** `index.ts` starts only the Telegram queue (if enabled) and `BUILD` processing. The rest is started by bot commands.
- **Queues are in memory.** A restart empties the AI and Telegram queues. `load_ai_queue` and `process_unposted` fill them again from the database.
- **A website is disabled while it is being parsed** and enabled again at the end. If the process stops in the middle, or parsing throws an error, it stays disabled (StubHub is enabled again after an error).
- **An event with an invalid image never leaves `PROCESSING`.** This is a known limitation, noted in `filterAiTagsGenerationQueueCandidates`.
- **OCR and AI can stop on their own**: OCR after billing errors or 3 failures in a row, AI after an OpenAI quota error.
- `utils/constants.ts` reads env variables on import, so env must be loaded first. Scripts and tests depend on import order.
- `services/ocr/googleVision.ts` creates its client on import. Mock it in tests.
- `services/puppeteer.ts` closes pages it does not recognize. Open pages only through `puppeteerService`.
- After AXS parsing, `axs.ts` closes the remote page at `/puppeteer-page/:id`, but proxy-server serves it at `/api/puppeteer-page/:id`. The call gets a 404, and the proxy closes the page after 5 idle minutes instead.

## Safety

- This repository is public. Never commit `.env.*`, `service-account*.json`, `cert/`, `static/` or `logs/`. All of them are in `.gitignore`.
- `static/data.json` holds site cookies and headers. Do not print it or paste it anywhere.
- When you add an env variable, add it to `example.env` and to the table in `README.md`.
- Keep delays and limits between requests to source websites.
