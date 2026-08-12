# UPDATE-IDEAS — Turning This Into a Tool AI Professionals Reach For

A full review of the codebase (2026-07-11) with concrete solution proposals, ordered by impact.
The honest framing: the bones are good — clean module separation in `functions/`, real security
middleware, Zod-validated structured outputs, a working generation pipeline. What separates it
from "personal project" and "exceptional tool" is: one live bug, an aging SDK surface, zero
observability into cost/latency, no persistence, and a frontend that doesn't know generation exists.

---

## 0. Bugs Found During Review (fix before anything else)

### 0.1 🔴 Only ONE scenario is ever generated (schema/prompt mismatch)

**Evidence:** every file in `logs/` contains exactly one `## Scenario` heading, despite the
prompt in `index.js:185` asking for "3-5 detailed and distinct scenarios" as a JSON array.

**Cause:** `getStructuredOutput(scenariosPrompt, ScenarioSchema)` passes `ScenarioSchema` —
a *single* scenario object (`functions/schemas.js`). Structured outputs *enforce* the schema,
so the model is forced to return one object no matter what the prompt says. The
`Array.isArray(scenariosResult) ? ... : [scenariosResult]` wrapper in `index.js:220` then
papers over it. `MIN_SCENARIOS`/`MAX_SCENARIOS` in `constants.js` are defined but never used.

**Fix:**
```js
// schemas.js
export const ScenariosResponseSchema = z.object({
  scenarios: z.array(ScenarioSchema).min(MIN_SCENARIOS).max(MAX_SCENARIOS),
});
```
Use it in `index.js`, drop the array-wrapping fallback, and delete the JSON-format example
from the prompt (structured outputs make it redundant — see 3.2).

### 0.2 🟡 Stale CLAUDE.md — describes a different project entirely

`CLAUDE.md` documents a *Python FastAPI agricultural advisory app* ("AI Agriculture Advisors",
`uv run pytest`, Jinja2/HTMX). Any AI coding assistant reading it will be actively misled.
**Fix:** rewrite CLAUDE.md for this repo: Node 18+ ESM, `npm start` / `npm run demo` /
`npm test`, `functions/` module conventions, the structured-output pattern.

### 0.3 🟡 Demo mode is an unbounded API-spend loop

`runDemoLoop` regenerates forever with only a 1-second retry delay on error
(`DEMO_ERROR_RETRY_DELAY_MS = 1000`). A misconfigured key or model that errors fast will
hammer the API. **Fix:** add a max-iterations cap and exponential backoff; require an explicit
`--loop` flag for continuous mode.

### 0.4 🟢 Minor correctness items

- `saveToFile.js`: `fs.existsSync` + `fs.mkdirSync` race → use `await fs.promises.mkdir(dir, { recursive: true })` (one line, no check needed).
- `index.html` fetch doesn't check `response.ok` — a 500 renders as an opaque parse error.
- `getStructuredOutput` returns `completion.choices[0].message.parsed` without checking for `refusal` — model refusals surface as `null` deep in the pipeline (see 2.3).

---

## 1. Modernize the AI Core (credibility with AI professionals starts here)

### 1.1 Upgrade the OpenAI SDK and drop the `beta` namespace

`openai@^4.63.0` uses `openai.beta.chat.completions.parse` — deprecated. SDK v5+ moved this
to stable `client.chat.completions.parse`, and the Responses API (`client.responses.parse`)
is now the recommended surface. **Proposal:** bump to latest `openai`, migrate
`getStructuredOutput.js` (it's the only call site — 10-minute change thanks to the existing
centralization), and bump `zod` 3 → 4 at the same time (`zodResponseFormat` compatibility
changed across major versions, so do them together).

### 1.2 Retries, timeout, and abort support

There is currently **zero** retry/timeout handling — one transient 429 kills a whole item.
**Proposal:** the OpenAI SDK has this built in; configure it in `openaiClient.js`:
```js
export const openai = new OpenAI({ apiKey, baseURL, maxRetries: 3, timeout: 60_000 });
```
Thread an `AbortSignal` from `ScenarioManager` through `getStructuredOutput` so an in-flight
generation can actually be cancelled (today "generation in progress" is unkillable except by
restarting the server).

### 1.3 Token/cost/latency telemetry — the #1 "pro tool" feature

AI professionals will not adopt a generation tool that can't tell them what a run cost.
**Proposal:** `getStructuredOutput` already sees `completion.usage` — capture it:
- Accumulate `{ model, promptTokens, completionTokens, latencyMs, callName }` per call into `ScenarioManager`.
- Expose totals on `/api/status` and in the CLI summary: `"Run complete: 23 calls, 41,203 tokens, ~$0.031, 48s"`.
- Append a run-metadata footer (model, cost, duration, prompt version) to every saved markdown report.

This is ~40 lines and transforms the tool's credibility.

### 1.4 Multi-model comparison mode (the killer feature)

You already have OpenRouter (100+ models) wired up — the differentiating feature is one flag
away: **run the same topic across N models and diff the results.**
- `POST /api/generate { topic, models: ["openai/gpt-4o-mini", "anthropic/claude-sonnet-5", "meta-llama/..."] }`
- Side-by-side dashboard columns per model; per-model cost/latency/schema-failure-rate.
- This turns "scenario generator" into "structured-output model evaluation harness with a
  built-in workload" — genuinely useful to people choosing a model for structured-output work.

### 1.5 Structured-output reliability scoreboard

Since the whole repo is named `oai-structured-output`, lean into it: track and report
schema-validation failures, refusals, and retry counts *per model*. Over time this produces
real data ("model X fails `StakeholdersSchema` 4% of the time") that no one else publishes
casually. Low effort: it's a counter in `getStructuredOutput` plus a table in the report.

---

## 2. Pipeline Architecture

### 2.1 Parallelize items (the remaining 3–5x)

Today: scenarios sequential → items sequential → only the 5 detail-calls per item run in
parallel. **Proposal:** flatten and run all items concurrently with a concurrency cap
(rate-limit friendly). No new dependency needed:
```js
const results = await Promise.allSettled(
  scenario.items.map(item => enrichItem(item))  // enrichItem = the existing 5-call block
);
```
With a simple semaphore (10 lines) or `p-limit` if preferred. Extracting `enrichItem(item)`
out of the 160-line `generateScenarios` function also fixes the biggest readability problem
in `index.js`.

### 2.2 Extract the pipeline from `index.js`

`index.js` is server + orchestrator + prompt library in one file. **Proposal:** move
`generateScenarios`, `runDemoLoop`, and the scenario prompt into `functions/pipeline.js`
(or a `lib/` dir). `index.js` becomes a thin route layer. This is also the prerequisite for
1.4 and for publishing the core as a library (6.4).

### 2.3 Real error taxonomy instead of `'N/A'` strings

Failed sub-generations currently become `{ event: 'N/A', ... }` sentinel objects that flow
into reports and the UI indistinguishable from real content. **Proposal:** carry
`{ ok: false, error: "..." }` per section, render a visible "⚠ failed to generate — retry"
state in the dashboard, and count failures in the run summary (feeds 1.5).

### 2.4 Pluggable analyzers

The five enrichers (ETA, Analogy, Stakeholders, Innovation, Timelines) are hardcoded in four
places (imports, Promise.allSettled, destructuring, markdown). **Proposal:** a registry:
```js
export const ANALYZERS = [
  { key: 'eta', run: generateETA, fallback: {...}, renderMd: ... },
  ...
];
```
Adding an analyzer (e.g., "Risks", "Counter-arguments", "Required policy changes") becomes a
one-object change. Do this only when you actually add a sixth analyzer — but the current
4-place duplication already justifies collapsing it.

---

## 3. Prompt & Schema Quality

### 3.1 Add `.describe()` and constraints to every schema

Structured outputs pass schema descriptions to the model — currently unused. Move guidance
out of prose prompts into the schema where it's enforced:
```js
export const ETASchema = z.object({
  eta: z.string().describe('One concise sentence with a specific timeframe, e.g. "By the early 2030s"'),
});
```
Same for `items: z.array(z.string()).min(3).max(5)`, title word limits, etc.

### 3.2 Delete redundant "Format your response as JSON..." blocks

Every generator prompt embeds a hand-written JSON example that the structured-output schema
already enforces. It wastes tokens on every call and can *conflict* with the schema (which is
exactly what caused bug 0.1). Remove all of them.

### 3.3 Prompt versioning

Move prompts into `functions/prompts.js` (or `prompts/*.md`) with a version string that gets
stamped into run metadata (1.3). AI professionals expect to answer "which prompt produced
this output?" — currently impossible.

---

## 4. Persistence & API

### 4.1 Run history with SQLite (`node:sqlite`)

Everything lives in one in-memory `ScenarioManager`; each run wipes the last, restarts wipe
everything, and the only durable artifact is a markdown file no UI can browse.
**Proposal:** Node 22+ ships `node:sqlite` — zero new dependencies. One `runs` table
(id, topic, model, created_at, cost, json blob). Endpoints:
- `GET /api/runs` — list past runs
- `GET /api/runs/:id` — full scenario data
- `GET /api/runs/:id/export?format=md|json` — download

(If staying on Node 18/20, `better-sqlite3` is the one justified new dependency.)

### 4.2 Progress streaming via SSE

`/api/status` exists but nothing consumes it. **Proposal:** a `GET /api/progress` SSE endpoint
(plain `res.write("data: ...\n\n")` — no library needed). `ScenarioManager` emits events
(`scenario:started`, `item:done`, `run:complete`); the dashboard renders results as they
arrive instead of after 40–60 seconds of silence. This is the single biggest perceived-quality
upgrade for the UI.

### 4.3 API hygiene

- Version the API (`/api/v1/`) before anyone external uses it.
- `POST /api/generate` should return a `runId` the client can poll/stream.
- Add `DELETE /api/generate` (abort current run — pairs with 1.2's AbortSignal).
- Document with a static `docs/API.md` first; OpenAPI/Swagger only if external consumers appear.

---

## 5. Frontend

### 5.1 Make the dashboard aware of generation

`index.html` fetches `/api/scenarios` once on mount — if you open it during/before a run you
see stale or empty data forever. **Proposal (in order of effort):**
1. Minimum: poll `/api/status` and refetch when `isGenerating` flips false (~15 lines).
2. Better: consume the SSE stream (4.2) and render incrementally with per-item skeleton states.

### 5.2 Add a "Generate" form to the UI

Generation currently requires curl-with-header or a TTY. A topic input + model dropdown +
generate button (calling `POST /api/generate` with the admin key from a password field) makes
the tool demoable to anyone. Add the demo-topic categories from `demos.json` as clickable
chips — that curated list is one of the project's genuinely distinctive assets.

### 5.3 Fix the frontend stack

- Tailwind 2 via CDN is deprecated and unmaintained. Either move to the Tailwind Play CDN
  (one line) or — simpler and dependency-free — replace with ~100 lines of vanilla CSS.
- Pin the Vue CDN version (`vue@3` floats on majors).
- Visual pass: the current red-heading-on-white with random black/yellow blocks reads as
  prototype. A single consistent card design + typography scale is a one-afternoon fix that
  changes how professional the tool feels.

### 5.4 Run browser

Once 4.1 exists: a sidebar listing past runs (topic, date, model, cost) with click-to-view.
This converts one-shot generations into an accumulating research artifact — the "tool" feeling.

---

## 6. Developer Experience & Trust Signals

### 6.1 Repo hygiene (30 minutes, do first)

- Move `test_security.js` → `tests/`, delete `reproduce_bug_5.js` (bug long fixed).
- Consolidate `zod_example.js`, `zod_kids_example.js`, `zod_kids_openai_example.js` → `examples/`.
- Prune root docs: `review.md` (internal review artifact), `GEMINI.md`/`AGENTS.md`/`CLAUDE.md`
  should be one canonical agent-instructions file with the others symlinked or deleted,
  `README4KIDS.md` + `HAPPY-PATH.md` → `docs/`.
- Stop committing `logs/` output (gitignore it; keep one sample as `docs/example-output.md`).
- Delete `.DS_Store`, add to `.gitignore`.

### 6.2 Lint + format + CI

`eslint` + `prettier` with default configs, plus a 20-line GitHub Actions workflow running
`lint` and `test` on push. Zero-config, and a green CI badge is table stakes for "tool people
would adopt."

### 6.3 Test coverage where it counts

Current: one integration file with heavy mocking (~30%). Priorities, in order:
1. Unit tests for the new `ScenariosResponseSchema` (regression-locks bug 0.1).
2. `getStructuredOutput` behavior: refusal handling, usage capture, retry path (mock the SDK).
3. Auth/validation edge cases on `/api/generate` (mostly exist — extend).
Skip chasing a coverage number; lock the bugs you've actually had.

### 6.4 Publish the core as a package (later)

After 2.2, `functions/` minus the server is a coherent library: "structured-output pipeline
with pluggable analyzers, multi-model support, cost tracking." Publishing `@ryanleej/scenario-engine`
(or similar) to npm is the path from "project" to "tool with users." Requires 2.2 + 1.3 + docs.

### 6.5 TypeScript — via JSDoc, not a migration

The JSDoc annotations are already thorough. Add `// @ts-check` + a `tsconfig.json` with
`checkJs: true` and run `tsc --noEmit` in CI. You get ~80% of TypeScript's value with zero
build step and zero rewrite. Only do a full `.ts` migration if the package (6.4) takes off.

---

## Prioritized Roadmap

| # | Item | Impact | Effort | Notes |
|---|------|--------|--------|-------|
| 1 | Fix single-scenario bug (0.1) | 🔥 Core output is 1/4 of intended | 1 hr | Live bug |
| 2 | Rewrite CLAUDE.md (0.2) + repo hygiene (6.1) | Trust/onboarding | 1 hr | |
| 3 | SDK v5 + zod 4 + retries/timeout (1.1, 1.2) | Reliability | 2–3 hr | One call site |
| 4 | Cost/token/latency telemetry (1.3) | Pro credibility | 2 hr | |
| 5 | Parallelize items + extract pipeline (2.1, 2.2) | 3–5x faster, unblocks rest | 3 hr | |
| 6 | Dashboard: status polling + generate form (5.1, 5.2) | Usability | 3 hr | |
| 7 | Schema `.describe()` + prompt cleanup (3.1, 3.2) | Output quality, token savings | 2 hr | |
| 8 | SSE progress streaming (4.2) | Perceived quality | 3 hr | |
| 9 | SQLite run history + run browser (4.1, 5.4) | "Tool" not "script" | 1 day | |
| 10 | Multi-model comparison (1.4) + reliability scoreboard (1.5) | The differentiator | 1–2 days | Needs 5 |
| 11 | CI + lint + ts-check (6.2, 6.5) | Trust signals | 2 hr | |
| 12 | Frontend visual pass (5.3) | Polish | ½ day | |
| 13 | npm package extraction (6.4) | Distribution | Later | After 5, 10 |

**Deliberately skipped** (YAGNI until proven needed): Redis/caching layer, Docker, WebSockets
(SSE covers it), Swagger/OpenAPI, multi-user accounts, full TypeScript migration, separate
frontend build. Each can be revisited when a concrete need appears.
