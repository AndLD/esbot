# esbot

The scraper service of an event search project for Los Angeles. It collects events from 11 ticketing and listing websites, removes duplicates, checks images, assigns category tags (from the source, from image text, or with AI) and stores the result in MongoDB. Users then search these events through a Telegram bot.

This is the main repository of the project. The project has three:

| Repository | Role |
| --- | --- |
| **esbot** (this one) | Scrapes and processes events, posts them to a Telegram channel for manual validation |
| [esbot-webhook](https://github.com/AndLD/esbot-webhook) | Public gateway: answers search requests from SmartSender and redirects link clicks |
| [proxy-server](https://github.com/AndLD/proxy-server) | Sends requests to source websites from another machine, with or without a browser |

## Architecture

![Architecture of the whole project](docs/architecture.png)

How the diagram maps to code:

| Diagram block | Where it lives |
| --- | --- |
| Scraper Service and all blue ETL workers | This repository, one Node.js process |
| JSON file config | `static/data.json`, created on first start |
| Public Gateway | [esbot-webhook](https://github.com/AndLD/esbot-webhook) |
| Proxy Server | [proxy-server](https://github.com/AndLD/proxy-server) |
| MongoDB | Shared by esbot, esbot-webhook and Appsmith |
| Appsmith Admin, SmartSender | External tools, configured outside these repositories |

## How an event is processed

1. **Parse.** A cron job runs every 3 hours and parses all enabled websites in parallel. Each new event is saved to the `events` collection.
2. **Cross-site duplicate check (CSDC).** Every 5 minutes, events with the same title and start time are grouped. The one from the most original source is kept, the others are marked as duplicates.
3. **Image validation.** Every 5 minutes, images of non-duplicate events are downloaded and checked for size, dimensions and format.
4. **Image OCR.** Every 2 minutes, Google Vision reads text from images of events that still have no category and subcategory, and tags are extracted from it.
5. **AI tags.** Every 2 minutes, events that are still not categorized are sent to OpenAI with web search, which picks one category and one subcategory.
6. **Manual validation.** Events with the `VALIDATION` status are posted to a Telegram channel, along with the reasons they need review.

An event that arrives with a valid category and subcategory skips steps 4 and 5 and gets the `READY` status right away. Events with no title, or only with tags that are not used for search, go to `VALIDATION` instead.

[esbot-webhook](https://github.com/AndLD/esbot-webhook) shows an event to users only when `status`, `duplicationStatus` and `imageValidationStatus` are all `READY`.

### Event statuses

| Field | Values |
| --- | --- |
| `status` | `PROCESSING` (waiting for tags), `BUILD` (message must be rebuilt), `VALIDATION`, `READY`, `ERROR`, `DISABLED` |
| `duplicationStatus` | `CS_DUPLICATION_CHECKING`, `CS_DUPLICATION`, `READY` |
| `imageValidationStatus` | `PENDING`, `INVALID`, `READY` |
| `imageOcrStatus` | `PENDING`, `SKIPPED`, `ERROR`, `READY` |

## Event sources

Use the label in bot commands.

| Label | Website | Extra setup |
| --- | --- | --- |
| `RA` | ra.co | |
| `DICE` | dice.fm | |
| `TICKETMASTER` | ticketmaster.com | `TICKETMASTER_API_KEYS`, and a `c-tmpt` header in `static/data.json` |
| `AXS` | axs.com | Uses proxy-server if `PROXY_URL` is set |
| `EVENTBRITE` | eventbrite.com | |
| `ALLEVENTS` | allevents.in | |
| `TODAYTIX` | todaytix.com | |
| `STUBHUB` | stubhub.com | |
| `LIVENATION` | livenation.com | `tmpt` cookie |
| `SEATGEEK` | seatgeek.com | `datadome`, `_ga_MYEXKXLE1H` and `_ga_44M3TK17XS` cookies. Uses proxy-server if `PROXY_URL` is set |
| `VIVIDSEATS` | vividseats.com | |

## Getting started

You need:

- Node.js 20 and npm
- MongoDB
- Google Chrome (plus `xvfb` on Linux)
- A Telegram bot and a channel where it can post
- An OpenAI API key
- A Google Cloud service account with access to the Vision API, for OCR

1. Install dependencies:

   ```bash
   npm ci
   ```

2. Copy `example.env` to `.env.development` and fill it in. The app loads `.env.<NODE_ENV>`, and `NODE_ENV` defaults to `development`.

3. Put the Google service account key in the project root as `service-account-development.json` (the suffix is the value of `NODE_ENV`). Without this file, Google Application Default Credentials are used.

4. If you set `PROXY_URL`, copy `cert.pem` from proxy-server to `cert/cert.pem`.

5. Start the app:

   ```bash
   npm run dev
   ```

6. **Turn on the workers.** After a start, parsing, CSDC, image validation, OCR and AI are all off, and every website is disabled the first time. Send these messages to your Telegram bot:

   ```text
   enable_website RA
   start_all_services
   ```

   Send `parse RA` to start parsing without waiting for cron.

## Environment variables

| Variable | Description |
| --- | --- |
| `TELEGRAM_BOT_TOKENS` | Required. Comma-separated bot tokens. Several bots share the posting load |
| `TELEGRAM_CHANNEL_ID` | Channel for manual validation |
| `TELEGRAM_DELAY_BETWEEN_MESSAGES_IN_CHUNK` | Pause between messages in ms. Default `3000` |
| `MONGO_DB_URI` | Default `mongodb://localhost:27017` |
| `MONGO_DB_NAME` | Database name. Must be the same as in esbot-webhook |
| `TICKETMASTER_API_KEYS` | Comma-separated Ticketmaster API keys |
| `PROXY_URL` | proxy-server address without a path, for example `https://203.0.113.10`. Leave empty to send requests directly |
| `OPENAI_API_KEY` | Required |
| `OPENAI_MODEL` | Default `gpt-4o` |
| `OPENAI_BATCH_MODE_ENABLED` | `1` sends AI requests through the OpenAI Batch API. The code marks this flow as unfinished |
| `SEND_PARSED_EVENTS_TO_TELEGRAM` | `1` posts `VALIDATION` events to the channel |
| `SEND_ALL_PARSED_EVENTS_FOR_VALIDATION` | `1` also posts `READY` events. Needs the previous variable |
| `SET_VALIDATION_STATUS_TO_ALL_PARSED_EVENTS` | `1` sends every parsed event to manual validation |
| `WEBHOOK_BASE_URL` | Public URL of esbot-webhook, used in message links |

## Bot commands

The service is controlled by plain text messages (no leading slash) to the Telegram bot. The most useful ones:

| Command | What it does |
| --- | --- |
| `get_status`, `getstat` | Show event counts and the state of services and queues |
| `start_all_services`, `stop_all_services` | Start or stop all workers. Add `except <name> <name>` to skip some |
| `start_service <name>`, `stop_service <name>` | One worker: `telegram_queue`, `parsing_cron`, `AI`, `OCR`, `image_validation`, `CSDC` |
| `enable_website <LABEL>`, `disable_website <LABEL>` | Turn a source on or off |
| `enable_all_websites`, `disable_all_websites` | Turn all sources on or off |
| `parse`, `parse <LABEL>` | Parse now. The source must be enabled |
| `stop_parsing <LABEL>`, `stop_parsing_all` | Stop a running parsing session |
| `set_date <LABEL> <date>` | Change the last parsed date of a source |
| `set_cookies <LABEL> <cookies>`, `get_cookies <LABEL>`, `clear_cookies <LABEL>` | Manage source cookies |
| `load_ai_queue` | Put waiting `PROCESSING` events back in the AI queue, for example after a restart |
| `process_unposted` | Queue events that were not posted to the channel yet |
| `process_build` | Rebuild messages of `BUILD` events now |
| `ping` | Check that the bot is alive |

All commands are in [`services/telegram/getSetupTelegramBot.ts`](services/telegram/getSetupTelegramBot.ts).

## npm scripts

| Script | What it does |
| --- | --- |
| `npm run dev`, `npm run staging` | Run from TypeScript with nodemon |
| `npm run build` | Compile to `ts-built/` |
| `npm run prod` | Run the compiled app. Set `NODE_ENV` yourself |
| `npm run pm2`, `npm run pm2-staging`, `npm run pm2-dev` | Run the compiled app with pm2 and the matching `NODE_ENV` |
| `npm test` | Compile, then run Jest |
| `npm run format` | Format with Prettier |
| `npm run logs` | Follow the newest log file (needs `ccze`) |

Three more scripts work on the real database from your env file: `run:csdc-live-validation` and `run:image-validation-live-test` change event statuses in it, and `analyze:time-discrepancies` analyzes start times.

## Deployment

The service runs on an Ubuntu VPS under pm2. [`vps-setup.sh`](vps-setup.sh) lists the setup steps. Go through it by hand instead of running it as is: it creates a sudo user and has its own clone URL.

To deploy an update:

```bash
npm ci
```

```bash
npm run build
```

```bash
npm run pm2
```

Then start the workers again with `start_all_services`, and send `load_ai_queue` to restore the AI queue.

## For contributors

See [AGENTS.md](AGENTS.md) for the code structure, conventions and known pitfalls. It is written for AI coding agents, but it helps people too.
