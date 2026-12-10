# Personal AI Assistant Backend

A CommonJS Node.js and Express API for a personal assistant with persistent memory. It uses Gemini for chat and embeddings, Turso/libSQL for storage, and optional Tavily search. The backend keeps conversation facts across sessions, retrieves relevant facts, and can call small server-side tools.

## Architecture

```mermaid
flowchart LR
  Client -->|x-api-secret| Express
  Express --> Security[Helmet, CORS, rate limits, Zod]
  Security --> Routes[Chat, streaming, memory, profile]
  Routes --> Chat[Chat service and tool loop]
  Chat --> Gemini[Gemini API]
  Chat --> Tools[Calculator, time, notes, reminders, web search]
  Tools --> Tavily[Optional Tavily API]
  Chat --> Memory[Memory service]
  Memory --> Turso[(Turso / libSQL)]
  Memory --> Gemini
```

## Features

- Backward-compatible `POST /chat` and Server-Sent Events at `POST /chat/stream`.
- Gemini function/tool loop with retries, fallback model support, and citations for Tavily results.
- Persistent facts deduplicated by embedding similarity, importance-aware recall, and rolling conversation summaries.
- Authenticated memory listing, deletion, forgetting, and profile endpoints.
- Calculator, Asia/Kolkata datetime, notes, reminders, and optional Tavily web search.
- Helmet, configurable CORS, per-IP chat/stream limits, Zod validation, timing-safe API-secret checks, and Pino structured logs.

## Setup in five steps

1. Install Node.js 18+ and dependencies: `npm install`.
2. Create a free Gemini API key and a Turso database. Create a Tavily key only if you want web search.
3. Copy `.env.example` to `.env` and fill in the required environment variables listed below. Keep `.env` private.
4. Run `npm test` to run the mocked test suite. Optionally run `npm run check:models` to list Gemini model capabilities and send a tiny `Reply OK` prompt to the configured chat model, fallback, and candidate Flash Lite models. Its generation checks print each model's HTTP status and whether it works with the configured key; the key is never printed.
5. Start the API with `npm start` (or `npm run dev` during development). The API listens on `PORT`, defaulting to 3000.

## Environment variables

| Name | Required | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` | Yes | Gemini API authentication |
| `GEMINI_FALLBACK_MODEL` | No | Chat model tried after retryable primary failures |
| `TAVILY_API_KEY` | No | Enables the web search tool |
| `TURSO_DATABASE_URL` | Yes | Turso/libSQL database URL |
| `TURSO_AUTH_TOKEN` | Yes | Turso database authentication |
| `API_SECRET` | Yes | Shared value for the `x-api-secret` request header |
| `PORT` | No | HTTP listen port |
| `CORS_ORIGINS` | No | Comma-separated allowed browser origins |
| `TRUST_PROXY` | No | Express trusted proxy setting; defaults to `1` for Render's single proxy hop. Set `false` to disable proxy trust. |
| `RATE_LIMIT_WINDOW_MS` | No | Rate-limit window in milliseconds |
| `CHAT_RATE_LIMIT_MAX` | No | Chat requests per IP per window |
| `STREAM_RATE_LIMIT_MAX` | No | Stream requests per IP per window |
| `DAILY_TOKEN_BUDGET` | No | Token usage percentage budget; defaults to 1,000,000 (percentage remains null until explicitly configured) |

## API reference

Protected endpoints require `x-api-secret: YOUR_SECRET`, except `GET /health`. JSON endpoints use `Content-Type: application/json`.

### `GET /health`

Public health check.

```sh
curl http://localhost:3000/health
```

### `POST /chat`

Accepts `{ "message": "...", "conversationId": 12, "private": false, "images": [{"mimeType":"image/jpeg","data":"BASE64_DATA"}] }`. Images are optional; up to three JPEG, PNG, or WebP images of 1.5 MB decoded each. Without a conversation ID, a conversation is created from the message. Private requests do not persist text or facts and do not offer note/reminder write tools. The response retains `reply`, `toolsUsed`, `sources`, and `usage`, and includes `conversationId`.

```sh
curl http://localhost:3000/chat -H 'Content-Type: application/json' -H 'x-api-secret: YOUR_SECRET' -d '{"message":"What is 18 percent of 2450?"}'
```

### `POST /chat/stream`

Accepts the same body as `/chat`. SSE events are `text`, `final` (with `toolsUsed` and `sources`), or `error`.

```sh
curl -N http://localhost:3000/chat/stream -H 'Content-Type: application/json' -H 'x-api-secret: YOUR_SECRET' -d '{"message":"Summarize current AI news"}'
```

### Conversation endpoints

All conversation endpoints require `x-api-secret: YOUR_SECRET`.
`GET /conversations` returns both `last_message_preview` and `lastMessagePreview` (normalized and limited to 80 characters) plus both `updated_at` and `updatedAt`.

```sh
curl http://localhost:3000/conversations -H 'x-api-secret: YOUR_SECRET'
curl http://localhost:3000/conversations -X POST -H 'Content-Type: application/json' -H 'x-api-secret: YOUR_SECRET' -d '{"title":"Planning"}'
curl http://localhost:3000/conversations/12 -X PATCH -H 'Content-Type: application/json' -H 'x-api-secret: YOUR_SECRET' -d '{"title":"New title"}'
curl -X DELETE http://localhost:3000/conversations/12 -H 'x-api-secret: YOUR_SECRET'
curl 'http://localhost:3000/conversations/12/messages?limit=50&before=100' -H 'x-api-secret: YOUR_SECRET'
```

### Notes and reminders

```sh
curl http://localhost:3000/notes -H 'x-api-secret: YOUR_SECRET'
curl -X DELETE http://localhost:3000/notes/5 -H 'x-api-secret: YOUR_SECRET'
curl http://localhost:3000/reminders -H 'x-api-secret: YOUR_SECRET'
curl http://localhost:3000/reminders -X POST -H 'Content-Type: application/json' -H 'x-api-secret: YOUR_SECRET' -d '{"text":"Call home","dueAt":"2026-12-10T09:00:00+05:30"}'
curl http://localhost:3000/reminders/5 -X PATCH -H 'Content-Type: application/json' -H 'x-api-secret: YOUR_SECRET' -d '{"done":true}'
curl -X DELETE http://localhost:3000/reminders/5 -H 'x-api-secret: YOUR_SECRET'
```

### `GET /export` and `GET /briefing`

Export returns conversations, messages, facts, notes, and reminders; optionally scope conversation/message data using `?conversationId=12`. Briefing returns today's date and due/overdue reminder summaries in Asia/Kolkata without a Gemini request.

```sh
curl 'http://localhost:3000/export?conversationId=12' -H 'x-api-secret: YOUR_SECRET'
curl http://localhost:3000/briefing -H 'x-api-secret: YOUR_SECRET'
```

### `GET /memories`

Lists stored facts.

```sh
curl http://localhost:3000/memories -H 'x-api-secret: YOUR_SECRET'
```

### `DELETE /memories/:id`

Deletes one fact by numeric ID.

```sh
curl -X DELETE http://localhost:3000/memories/12 -H 'x-api-secret: YOUR_SECRET'
```

### `POST /memories/forget`

Deletes facts embedding-similar to the supplied query.

```sh
curl http://localhost:3000/memories/forget -X POST -H 'Content-Type: application/json' -H 'x-api-secret: YOUR_SECRET' -d '{"query":"I no longer work at ExampleCo"}'
```

### `GET /profile`

Returns a compact profile summary and saved facts.

```sh
curl http://localhost:3000/profile -H 'x-api-secret: YOUR_SECRET'
```

### `GET /usage`

Returns today's and all-time token totals, request count, configured daily budget, and budget percentage. Today's window starts at midnight America/Los_Angeles.

```sh
curl http://localhost:3000/usage -H 'x-api-secret: YOUR_SECRET'
```

## Render deployment notes

- Use `npm install` as the build command and `npm start` as the start command.
- `TRUST_PROXY` defaults to `1`, matching Render's single proxy hop and allowing per-client rate limiting behind its proxy.
- Configure the required variables in Render’s environment settings. Set `CORS_ORIGINS` to the exact frontend origins when browser clients are used.
- Render’s free web services may sleep when idle. Persistent memory is stored in Turso rather than the service filesystem.
- Schema migrations run automatically when the server starts.
- Keep model usage within Gemini’s free-tier quotas. `GEMINI_FALLBACK_MODEL` is optional and should also be an available model on the chosen API tier.

## Design decisions

Facts are stored with embeddings so retrieval can match meaning rather than exact words. Similarity above a fixed threshold updates an existing fact instead of duplicating it. Recall combines similarity, an extraction-time importance score, and recency. A bounded recent-message window keeps prompts smaller; older turns are condensed into a stored summary and supplied alongside retrieved facts. This keeps memory simple for a single-user assistant without introducing a separate vector database.
