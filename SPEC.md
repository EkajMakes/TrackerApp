# SPEC.md — Habit Gamification PWA

Version: rev. 10 (stage 7: Now is the landing view, sequences, no floor, grace days, to-dos)
Status: **built** — engine, storage, six-tab UI (Now · Today · Schedule · Info · History · Open
Tabs), PWA shell, export/import, undo, records and the week simulator. Not yet done: a check on
the real device.

---

## 1. Overview & constraints

A single-user, offline-first habit tracker, installed to the iPhone home screen from GitHub
Pages. **Points are a score, not currency** — there is nothing to spend them on. The reward is
the streak ladder (§6.1) and the records that only move when you beat them (§10.6).

**Starting is harder than doing.** Since stage 7 every screen is judged on that: it lowers the
cost of starting, or it removes a decision, or it does not ship.

| Constraint | Decision |
|---|---|
| Stack | Vanilla HTML/CSS/JS. No framework, no bundler, no build step. ES modules loaded directly by Safari. |
| Storage | IndexedDB only. No `localStorage` for anything that matters, no server, no runtime network calls. |
| Hosting | GitHub Pages (https origin). Online on first load; fully functional offline thereafter, including airplane mode and cellular. Never depends on the user's PC. |
| Install | `manifest.json` + service worker → "Add to Home Screen" yields a standalone, chrome-less app with its own icon. |
| Target | iPhone Safari. Mobile-first, one-handed, large tap targets (min 44×44 pt). |
| Time | Day boundary 02:00 `America/Chicago`; week boundary Monday 02:00 `America/Chicago`. IANA identifier only — no hardcoded UTC offset anywhere. |
| Config | Everything tunable lives in `config.json`; the daily plan lives in `schedule.json`. No point value, task, tier name, multiplier or colour is duplicated in code. |

### Definitions used throughout

- **app-day `D`** — the interval `[D 02:00, D+1 02:00)` in `America/Chicago`, labelled with
  the calendar date `D` (`YYYY-MM-DD`). A tap at 01:30 Tuesday belongs to app-day **Monday**.
- **`appDate`** — that label, `YYYY-MM-DD`.
- **`weekKey`** — the `appDate` of the Monday that opens the app-week containing a given app-day.
  An app-week runs Monday 02:00 → next Monday 02:00 and contains exactly seven app-days.
- **weekday roster** — derived from the `appDate` label, so the 01:30-Tuesday tap is rostered
  against Monday's task list.
- **week boundary** — the instant that closes app-day Sunday, i.e. Monday 02:00. Every week
  boundary is also a day boundary; the reverse is not true.

---

## 2. File layout

```
/index.html                 single page, six sections
/manifest.json              name, icons, display:standalone, theme colors
/service-worker.js          versioned shell cache + authored JSON network-first
/icons/
    icon-192.png
    icon-512.png
    apple-touch-icon.png    (180×180 — iOS ignores manifest icons for the home screen)
/css/
    style.css               layout, components
    stage5.css              tap feedback, undo
    stage6.css              Schedule, records, the typed reset
    stage7.css              the tier hero, Now, Info, Open Tabs, celebrations
/config.json                read at runtime, never written
/schedule.json              daily time blocks; read at runtime, network-first like config
/quotes.json                daily quotes; same treatment
/js/
    config.js               fetch, validate, freeze config
    time.js                 PURE — Intl-based boundary math
    scoring.js              PURE — the engine: settlement, multiplier, caps, penalties
    views.js                PURE — presentation derivations on top of the engine (§6.6)
    schedule.js             PURE — schedule.json parsing, 24+ notation, current block (§10.7)
    now.js                  PURE — picks the one next action and the transition line (§10.8)
    rollover.js             orchestrator: DB in → scoring.js → views.js → DB out;
                            also the only read path the ui/ modules use
    db.js                   IndexedDB open/upgrade, CRUD, indexed queries, export/import
    app.js                  entry point: owns the clock and the DOM shell (§6.7)
    ui/
        header.js           the tier hero, the pinned points row, the transition line
        fx.js               the canvas particle layer behind the tier (§10.9)
        feel.js             collapse, points flight, rolling counter, celebrations
        now.js              the one card
        today.js            roster, to-dos, the undo control
        schedule.js         today's blocks as a timeline
        openTabs.js         things left undone, at most three at a time
        info.js             the daily quote and the to-do editor
        history.js          weekly rollups + inline-SVG charts (no library)
        dom.js              element helpers shared by the screens
    devtools/
        weekSimulator.js    drives the pure engine from a hypothetical scenario (§12)
/tests/
    time.test.js
    scoring.test.js
    rollover.test.js
    export.test.js          export/import round-trip and the import guard
    undo.test.js            the undo allowance and voided-record rules
    ladder.test.js          the seven-rung multiplier and the records derivation
    schedule.test.js        24+ notation, the app-day, current block and gaps
    reset.test.js           the schema migrations and the reset
    stage7.test.js          Now, timers, sequences, grace days, double days, to-dos, quotes
    ui.test.js              the Now / Today / Info / Open Tabs renderers
    fx.test.js              reduced motion and the hidden-document stop
    shell.test.js           every shipped file is in the precache list
    dom-stub.js             the minimal DOM the render tests need (no dependency)
    helpers.js              config variants and scenario builders, shared with the simulator
/package.json                "type": "module" + the test script. One devDependency, fake-indexeddb,
                            used only by tests/rollover.test.js. No runtime dependency, no build step.
/SPEC.md
/CLAUDE.md
/BUILD_PROMPT.md            (existing)
```

`time.js`, `scoring.js`, `schedule.js`, `now.js` and `views.js` are free of DOM, IndexedDB, `Date.now()`, and
`new Date()`-without-argument. That is what makes them runnable unmodified under
`node --test`. The dependency direction never reverses:

```
time.js ─┬─> scoring.js ──┬─> views.js ──┐
config.js┘                │   schedule.js┤
                     db.js ──────────────┴──> rollover.js ──> app.js ──> ui/*
```

### Service worker policy

- **App shell** (`index.html`, CSS, all JS, icons, manifest): cache-first against a versioned
  cache name (`tracker-shell-v<N>`), built from the single constant `CACHE_VERSION` at the top
  of `service-worker.js`. **Bump it by hand to ship a build** — nothing bumps it automatically,
  and cache-first never asks, so a stale shell would otherwise be served forever. The `activate`
  handler deletes older `tracker-*` caches. This is what makes an airplane-mode cold start work.
- **`config.json`, `schedule.json` and `quotes.json`**: **network-first with cache fallback**, so a reload
  while online always picks up a retune or a changed block, and offline the last good copy runs.
  Both are *also* precached at install, because the first page load fetches them before the
  worker controls the page — without that, a user who installs and immediately goes offline
  would have a shell but no economy and no schedule to boot with.
- **Precaching is best-effort.** Every `caches` call is wrapped: if CacheStorage refuses to open
  (storage pressure, eviction, a private-mode quirk), install still succeeds. A worker that goes
  redundant during install takes the fetch handler with it, leaving *no* offline shell at all —
  strictly worse than an empty cache that fills in lazily on first use.
- **An update reloads the page it replaces.** Config is network-first and the shell is cache-first,
  so the first open after a deploy runs OLD code against NEW config, which validation may rightly
  refuse. When a new worker replaces an old cache it navigates open windows once, so that screen
  repairs itself.
- Nothing else is ever fetched at runtime.

### Install (`manifest.json` + iOS meta)

`display: standalone`, portrait, `#4c3a63` background and theme colour to match the icon artwork, `start_url` and `scope`
relative so the app works from a GitHub Pages project subpath. iOS ignores manifest icons for
the home screen, so `apple-touch-icon` (180×180) is linked directly, alongside
`apple-mobile-web-app-capable` and a black-translucent status bar. Replacing the art is a file
swap, a `CACHE_VERSION` bump, **and** a new `?v=` on every icon URL — iOS keys its icon cache on
the URL and will not refetch otherwise.

---

## 3. Configuration & startup validation

`config.js` fetches `config.json`, validates it, deep-freezes it, and exposes it. Validation
throws loudly (a full-screen error panel, not a silent console warning) rather than booting
with a broken economy:

1. **`penalty = round(points * penaltyRatio)`** for every `quota`, `daily` and `sequence` task. It is
   derived; a config that also states a `penalty` must agree or boot fails, listing every offender.
2. Every task has a known `type` (`quota` | `daily` | `sequence` | `target` | `bonus` | `tracker`).
3. Type-required fields present: `quota` → `target`, `points`; `daily` → `points`; `sequence` →
   `points` and a non-empty `steps` with unique ids; `target` → `target`, `points`, `targetBonus`; `bonus` → `points`, `dailyCap`.
4. `days` is `"all"` or an array drawn from `mon…sun`. `dayFlags` keys likewise.
5. `dailyTarget` defaults to `1` when absent on a `daily` task; must be a positive integer.
6. Streak tiers sorted ascending by `at`, multipliers ≥ 1, `fx` one of the eight known names.
7. `balanceFloor` must be `null`. The clamp no longer exists, so a number there would be a promise
   the engine does not keep.
8. `bonusWeeklyCap`, `skipsPerWeek`, `graceDaysPerWeek` ≥ 0; `resetsAllowed` is `null` or ≥ 0.
9. `customTasks` limits are sane and `penalized` is `false` — to-dos are extra credit.

**Config is not versioned into the database.** Changing a point value retunes the future only;
already-recorded `pointsAwarded` and `actualDeduction` values are historical fact and are never
recomputed. A `daily` task deleted from config stops generating failures from the next rollover;
its past entries remain in history and export.

---

## 4. IndexedDB schema

Database `habitTracker`, **version 3**. Nine object stores. **Nothing is ever deleted from any
store** — end-of-life is a state transition on a retained row, which keeps the JSON export a
complete record of everything that ever happened.

### `completions` (keyPath `id`) — append-only event ledger, source of truth for all counts

| field | notes |
|---|---|
| `id` | `cmp:<taskId>:<ISO timestamp>` |
| `taskId` | key into `config.tasks`, or the id of a `customTasks` row |
| `timestamp` | UTC ISO string, real wall-clock instant of the tap |
| `appDate` | derived from `timestamp` at write time |
| `weekKey` | derived from `appDate` at write time |
| `taskType` | snapshot of the type at completion time |
| `pointsAwarded` | number, or **`null` while a `bonus` completion is unsettled** |
| `multiplierApplied` | the tier multiplier used, or `null` if unsettled / zero-award |
| `settledAt` | UTC ISO; equals `timestamp` for everything except `bonus` |
| `gateReason` | `'anchor-missing'` \| `'weekly-cap'` \| `'over-target'` \| `'daily-cap'` \| `'task-retired'` \| `null` |
| `value` | numeric payload for `weight` / `tracker` tasks, else `null` |
| `unit` | snapshot from config (`"lbs"`) |
| `poolLabel` | chosen label for pool-backed `bonus` tasks (`chore`), else `null` |
| `anchor` | snapshot, so retiring or retuning a task never rewrites past streaks. The v3 upgrade stamps it on rows of the retired anchors (`class`, `certs`, `study`) |
| `stepId` | which step of a `sequence` this was, else `null` |

A **target bonus** is recorded here too, as a synthetic completion with
`taskType: 'target-bonus'` and the deterministic id `tb:<taskId>:<weekKey>`. It is a
point-earning event, so it belongs in the ledger the export dumps and the History
view reads, and its deterministic id makes a replayed week close a no-op. A *missed*
target instead appends to **`missedTargets`** — `{ id: 'miss:<taskId>:<weekKey>',
taskId, label, weekKey, target, reached, forfeited, at }` — which is display-only:
not a failure, not skip-redeemable, never a balance change.

Indexes: `by_taskId_weekKey` (`[taskId, weekKey]`), `by_appDate`, `by_weekKey`,
`by_settledAt` (unsettled bonuses are the rows where `pointsAwarded` is `null`; IndexedDB
does not index `null`, so unsettled rows are found via the `by_appDate` range for the day
being settled and filtered in memory — the set is tiny).

### `failures` (keyPath `id`) — never deleted

| field | notes |
|---|---|
| `id` | deterministic, and **keyed differently by kind**: `daily` → `fail:<taskId>:<incurredAppDate>:<n>`, `quota` → `fail:<taskId>:<incurredWeekKey>:<n>` (`n` = 0-based index within that group). A quota shortfall belongs to a *week*, not to whichever Sunday happened to close it, so the week key is the semantically correct idempotency key and stays stable if that boundary is ever reprocessed. |
| `taskId`, `label` | label snapshotted so history survives config edits |
| `kind` | `'daily'` \| `'quota'` \| `'sequence'` |
| `incurredAppDate` | the app-day that closed (for `quota`, the Sunday that closed the week) |
| `incurredWeekKey` | the week the miss belongs to |
| `redeemThroughWeekKey` | last week during which this entry is redeemable — see §5.2 |
| `penalty` | the configured value, for display |
| `actualDeduction` | what the miss cost, and what a skip refunds. Always equals `penalty` now; rows from before stage 7 may be lower, where the old floor absorbed part |
| `createdAt` | UTC ISO of the boundary instant that wrote it |
| `resolvedAt` | `null` while open |
| `resolvedVia` | `'skip'` \| `'expired'` \| `null` |
| `resolvedBySkipId` | set when `resolvedVia === 'skip'` |

Indexes: `by_redeemThroughWeekKey`, `by_incurredWeekKey`, `by_taskId`.
**Open** = `resolvedAt === null`.

### `archive` (keyPath `id`) — rows rescued from cut features

`{ id: 'archive:<store>:<originalId>', store, archivedAt, archivedBecause, row }`, index
`by_store`. Nothing writes here at runtime.

The shop was removed in stage 6, which retired the v1 `redemptions` store. **Cutting a feature
is not permission to lose its history**: `migrateToV2` copies every redemption row into
`archive` inside the same version-change transaction and drops the store only afterwards. The
export has always promised every redemption ever made, and that promise outlives the feature
that created them.

### `customTasks` (keyPath `id`) — user-written to-dos

`{ id: 'custom:<ISO>', label, points, note, createdAt, editedAt }`. Whether one is done is **not**
stored: it is done when a live completion carries its id as `taskId`. So an undo reopens it, and
editing its points cannot touch what a past completion recorded.

### `graceDays` (keyPath `id`) — days the streak was held

`{ id: 'grace:<appDate>', appDate, weekKey, at, streakHeld }`, index `by_weekKey`. See §6.8.

### `meta` (keyPath `id`) — exactly one row, `id: 'meta'`

`{ id: 'meta', resetsUsed, lastResetAt }`.

Deliberately **not** part of the world. The world is precisely what a reset erases, so a
`resetsUsed` living there would be erased by the very reset it counts.

### `skips` (keyPath `id`)

`{ id, source: 'weekly-grant' | 'purchase', grantedWeekKey, grantedAt, redemptionId, spentAt, spentOnFailureId, lapsedAt }`.
Deterministic ids: `skip:grant:<weekKey>:<n>` and `skip:buy:<ISO>`.
**Available** = `spentAt === null && lapsedAt === null`.
Index `by_grantedWeekKey`.

### `state` (keyPath `id`) — exactly one row, `id: 'app'`

`{ id:'app', schemaVersion, lastProcessedTimestamp, lastSettledAppDate, balance, currentStreak, currentWeekKey, installedAt, activeTimer }`

`activeTimer` is `null` or `{ taskId, startedAt }` — a start **timestamp**, never a counter, so it
survives reload and app close. It is not a record of anything: stopping clears it, and so does the
day boundary, so a timer forgotten overnight never hides the morning's card.

`lastSettledAppDate` is the app-day most recently settled. It is the guard that
makes a *day* un-settleable twice even if a caller replays boundaries from a rewound
pointer — the deterministic ids stop duplicate rows and the pending filter stops a
second bonus award, but only this guard stops the streak from incrementing twice.

Only these six values are cached. Weekly quota/target counts, bonus headroom, skip balance,
the failure log and every record are **derived from the ledgers on demand**. That is the
mechanism that makes rollover idempotent by construction: there is no denormalized counter
that a double-run could double-increment.

`state.balance` is the **settled** balance. It deliberately **excludes the current app-day's
unsettled `bonus` completions**, which have `pointsAwarded: null` until day close — see §6.5.

### Export and import

`exportDatabase(db, cfg, now)` reads **every store in full**, straight from IndexedDB rather
than from any in-memory view: completions (including the synthetic `target-bonus` records and
still-pending bonuses), failures open / redeemed / expired, redemptions, skips available /
spent / lapsed, missedTargets, the state row, and a snapshot of the config in use. The History
tab writes it out as `tracker-export-YYYY-MM-DD.json` (Web Share on iOS, a download elsewhere).

`importDatabase(db, dump, options)` is its counterpart, for restoring a backup. It puts rows by
their own ids and **clears nothing** — there is still no delete path anywhere in `db.js`. Wiping,
when that is genuinely wanted, is `indexedDB.deleteDatabase` at the call site.

Import is the one operation that can bury real history, so it is **guarded**:

| check | behaviour |
|---|---|
| `schemaVersion` differs from `DB_VERSION` | **refused outright**, naming both versions. Not waivable by any confirmation — a mismatched file could scramble history in ways no prompt can make safe. |
| the target database already holds completions | needs `confirmOverwrite`. The refusal names **both worlds** — *"This database has 47 completions through 2026-09-14; the file has 31 completions through 2026-09-02"* — so the choice is made with the numbers in view. |
| the file's newest record predates the database's newest | needs `confirmStale`, **separately**. Confirming the overwrite does not waive it: restoring a stale backup over newer data is the specific mistake worth being loud about. |

### The reset — the one named exception

History ends with a Danger section holding the only destructive control in the app. It is the
**single named exception** to never-delete, and it is scoped as narrowly as the need allows:

| gate | why |
|---|---|
| **`config.resetsAllowed`** (`null` — unlimited) | the old single-use limit existed to protect the data, and the forced export already does that. A number still limits it. |
| **a completed export first** | the typing field does not appear until a file has actually been written. "I meant to back up first" is the regret the whole flow exists to prevent. A *cancelled* share counts as no backup and the gate stays shut; a share that fails for any other reason falls back to a download, so the gate is never unreachable. |
| **typing `RESET` exactly** | nothing matches it by accident. |
| **`meta.resetsUsed` survives the wipe** | read before, rewritten after, into the `meta` store of the re-created database, so resets stay counted for the record. |

With a numeric limit spent, the section is replaced by a line saying so, and `resetEverything` refuses with
`no-resets-left` without touching the database. `tests/reset.test.js` covers the whole cycle,
including that a refused reset leaves the data deep-equal to what it was.

`inspectImport(db, dump)` returns the same report (`blocking`, `needsConfirmation`, `target`,
`file`) without writing anything, so a UI can show the numbers before asking. A matching backup
into an empty database needs no confirmation at all.

`tests/export.test.js` covers the round trip — export, delete the database, reimport, assert the
restored world is deep-equal to the original, then keep settling and completing tasks against the
restored copy — plus each of the three refusals and the unprompted fresh restore.

### First run

`state` seeded with `balance: 0`, `currentStreak: 0`, `lastProcessedTimestamp = now`,
`currentWeekKey = weekKeyOf(now)`, and `skipsPerWeek` weekly-grant skips for the current week.
No retroactive settlement of days before install.

---

## 5. Time module (`time.js`)

All functions take an explicit instant (epoch ms or ISO) — none reads the clock.

```js
appDateOf(instantMs, cfg)          // → 'YYYY-MM-DD'
weekKeyOf(appDate, cfg)            // → Monday's 'YYYY-MM-DD'
weekKeyAfter(weekKey)              // → weekKey + 7 days
weekdayOf(appDate)                 // → 'mon'…'sun'
dayBoundaryInstant(appDate, cfg)   // → epoch ms of that app-day's 02:00 open
nextDayBoundaryAfter(instantMs, cfg)
isWeekBoundary(appDate)            // true when appDate is a Sunday (its close is Monday 02:00)
```

**How the offset is obtained without hardcoding one.** `Intl.DateTimeFormat` with
`timeZone: 'America/Chicago'` and `hourCycle: 'h23'` formats the UTC instant into local
wall-clock parts; the shift from those parts back to a UTC instant gives the zone's true
offset at that instant. Converting a wall-clock time to an instant uses the standard
two-pass fixpoint (guess with the offset at the naive instant, re-derive, re-apply), which
resolves correctly on both DST edges.

**DST behaviour at 02:00 Central.** The US spring-forward transition is at 02:00 local — the
exact boundary hour. The two-pass conversion resolves the nonexistent 02:00 on that Sunday
forward to 03:00 CDT, and the ambiguous fall-back hour to the first (CDT) occurrence. The
practical consequence is that a day boundary can be up to one hour long or short twice a
year; no day is ever skipped or processed twice, because the walk enumerates *app-days*, not
fixed 24-hour spans.

---

## 6. Scoring engine (`scoring.js`) — pure

Signature shape: every function takes `(state, ledgerSlice, config, nowMs)` and returns a
plain description of what changed. It never touches the DOM, IndexedDB, or the clock.

### 6.1 The streak ladder

Seven named rungs plus an open-ended eighth, all read from `config.streak.tiers` — names,
thresholds, multipliers and colours alike. Nothing about the ladder is hardcoded.

| Streak | Tier | Multiplier |
|---|---|---|
| 0 | Cold | 1.00x |
| 1 | Spark | 1.05x |
| 2 | Embers | 1.10x |
| 3 | Blaze | 1.15x |
| 4 | Burning | 1.20x |
| 5 | Inferno | 1.30x |
| 6 | Primal Burn | 1.40x |
| 7+ | Conflagration | 1.50x, climbing |

Each rung also names an `fx`, drawn by the particle layer (§10.9).

Above the **last** rung the ladder keeps going. With threshold `T`, top multiplier `M` and
`config.streak.beyondTopTier = { perDay, max }`:

```
multiplier(N) = min(max, M + (N - T) * perDay)
```

so day 7 pays 1.50x, day 20 pays 1.76x, and day 57 reaches 2.50x and stays there for as long
as the run lasts. Arithmetic is rounded to two decimals at each step, because
`1.5 + 13 * 0.02` is otherwise `1.7600000000000002` and the UI would show it.

`tierFor()` returns the rung plus what the screen needs to describe it — whether this is the
open-ended rung, how many days into it, whether the cap is reached, and what tomorrow pays —
so no renderer ever does ladder arithmetic.

The older rules are untouched: the multiplier applies to **earned points only**, never to
penalties or refunds, and it is always the tier settled at the **day's start** (§6.2).

### 6.2 Streak timing — documented, deliberate lag

The streak increments at **day rollover**, so points earned *during* an app-day use the tier
that was settled at that day's **start**. Completing a 10th consecutive anchor day therefore
does not pay Burning until day 11.

The Today header must display **the tier currently being applied**, not the tier the user is
on track to reach. A secondary line may read "1 more day → Burning 1.20×" but the headline
number is always the live multiplier. This is the single most likely thing to be mistaken for
a bug, so the UI states it rather than hiding it.

### 6.3 Award rules by task type

| type | at tap | at day close | at week close |
|---|---|---|---|
| `quota` | `points × tier`, or **0 once the weekly `target` is already met** unless `extraEarnsPoints` (then full points, uncapped) — `gateReason:'over-target'` | — | one Failure **per unit short** |
| `quota` with `dailyCap` / `doubleDayBonus` | the 2nd completion in an app-day pays `(points + doubleDayBonus) × tier`. Past `dailyCap` a completion is recorded at 0 with `gateReason:'daily-cap'` and **does not count toward the weekly target** — otherwise six taps on one Monday would dodge five failures | — | as `quota` |
| `sequence` | each step pays `round(points / steps.length) × tier`. Steps go in order; a tap naming any other step is refused, and a `capture: "number"` step is refused without its number | one Failure for the **remaining steps only**: `round(penalty × missing / steps.length)` | — |
| custom to-do | its own points `× tier`, once | never penalised, never an anchor | — |
| `daily` | `points × tier` for each completion up to `dailyTarget`; beyond that 0 unless `extraEarnsPoints` | one Failure **per completion short** of `dailyTarget` | — |
| `target` | `points × tier` on every completion | — | `targetBonus × tier` **once** if `count ≥ target`; otherwise **"bonus missed"** — not a Failure, not skip-redeemable |
| `bonus` | **nothing** — recorded with `pointsAwarded: null` | settled: see §6.4 | — |
| `tracker` | `points × tier` for logging | — | — |

**Weight scoring, restated because it matters:** points are awarded for *the act of recording*.
The recorded number never affects points, penalties, streaks, or multipliers. It is stored for
history and charting only. The weigh-in is the first step of `launch`: logging 300 lbs and logging
150 lbs pay identically.

`tracker` is implemented but currently unused by `config.json`; it exists so a future retune can
add a value-logging task with no penalty.

### 6.4 Bonus gating — settled at day close, not at tap

Scoring a bonus at tap time cannot be correct: whether it pays depends on facts not yet known
(will an anchor land later today? will the weekly cap absorb it?). So:

- A bonus tap records immediately with `pointsAwarded: null`. `dailyCap` **is** enforced at tap
  time — it caps the number of completions, not points, and needs no future knowledge.
- At day close, the day's bonus completions settle in timestamp order:
  - if `bonusRequiresAnchor` and the day had **zero** anchor completions → all award 0,
    `gateReason: 'anchor-missing'`;
  - otherwise each pays `min(round(points × tier), remainingWeeklyHeadroom)` where headroom is
    `bonusWeeklyCap − bonus points already awarded in that day's own weekKey`. A partially or
    fully absorbed award gets `gateReason: 'weekly-cap'`.
  - `tier` is the one settled at that day's start (§6.2), and settlement runs **before** the
    streak increments.
- **This is still "score once, never retroactively."** The score is computed a single time,
  at day close, when both inputs are final. A chore done at 9am and an anchor done at 8pm land
  in the same settlement, so doing chores early is no longer punished.

### 6.5 Provisional bonus points — pending vs. settled

Because bonus completions settle at day close, **the current day's bonus points are not in
`state.balance`**. The balance shown is always the settled one; pending points are shown
beside it, never folded into it.

```
pending       = Σ round(task.points × tierFor(state.currentStreak))
                over today's completions where pointsAwarded === null
anchoredToday = any completion today on a task with anchor: true
locked        = config.bonusRequiresAnchor && !anchoredToday
```

**The figure is gate-aware.** The anchor gate is knowable *now*, so a plain "+29 pending" on a
day with zero anchor completions would advertise points that settlement is guaranteed to award
as 0 — precisely the misread the figure exists to prevent.

- **Locked** (no anchor completed yet today) — render `+29 locked — complete an anchor task`.
  Not a pending figure and not a promise: a stated condition, with the action that clears it.
- **Unlocked** (an anchor has landed) — render the normal `412 pts (+29 pending)`, the pending
  figure visually subordinate to the settled number. The switch happens the instant the day's
  first anchor is tapped, which is also the moment the locked-but-tappable bonus tiles unlock.
- **The weekly cap remains an estimate** in both states, and the UI says so in words next to
  the figure: the cap can absorb part of the total at settlement. Remaining weekly headroom is
  shown alongside so that case is predictable rather than surprising. The cap is now the *only*
  source of drift — the tier is fixed for the whole app-day (§6.2), and the anchor gate is
  reflected live.

### 6.6 `views.js` — presentation derivations

A `ui/` module computes nothing. It turns a view model into elements and wires taps to
actions; every number, label, gate state, progress figure and sort order arrives already
derived. Those derivations live in `views.js`, which is **pure on the same terms as the
engine** — no DOM, no IndexedDB, no `Date.now()`, the instant passed in as an argument —
so it is testable under `node --test` and cannot drift from the rules.

It owns exactly four things beyond the pass-throughs of `pendingSummary`, `groupedFailures`
and the pending summary:

| derivation | what it produces |
|---|---|
| **roster assembly** | today's rostered tasks with per-task progress (`done/target`, day / week / cap scope), day flags, `awardNow` at the tier in force, and the per-tile locked / cap-reached / over-target states |
| **weekly rollups** | completions grouped by `weekKey` into per-task counts and points, with the week's penalties, skip refunds and net, and pending bonuses reported as pending rather than as zero |
| **balance series** | every balance-moving event (awards, penalties, skip refunds, redemptions) sorted and accumulated into a running line. `state.balance` remains authoritative; the series is for shape |
| **weight series** | the recorded values, in order, with bounds. **Value only** — no points, penalty, multiplier or other scoring signal travels with it |

What it must never do is decide a rule. Points, penalties, gates, caps and tiers are read
from `scoring.js` and `config.js`; `views.js` only arranges the answers. `rollover.js`
re-exports it through `loadView()`, which settles first, so the `ui/` modules have exactly
one read path and never touch `db.js`.

### 6.65 Undo — a bounded correction, not a rewind

Undo exists for the misclick, and every constraint below exists to keep it from
becoming a general rewind of history:

| rule | why |
|---|---|
| **`undosPerDay` (config) per app-day**, resetting at the day boundary | a small allowance stays a correction; unlimited undo would make the economy advisory. Read from config, never hardcoded, and once spent the controls vanish rather than sitting disabled. |
| **same app-day only** | after rollover the completion has already fed penalties, the streak and bonus settlement. Reopening it would mean rescoring a closed day, which nothing in this app does. |
| **never deletes** — writes `voidedAt` and `voidedRefund` | CLAUDE.md rule 1, with no exception carved out for undo. The tap stays in the ledger and in the export forever. |
| **refunds exactly `pointsAwarded`**, read off the record | a mid-week retune, or a tier change since the tap, must not make the refund differ from what was banked. An unsettled bonus (`null`) banked nothing, so it refunds nothing. |
| **cannot raise the balance** | asserted in code: if the new balance exceeds the old, the engine throws rather than persisting a scoring error. |

A voided completion counts for **nothing**: not quota, not `dailyTarget`, not bonus
headroom, not anchor status, not the streak. This is enforced in one place — every
ledger query in `scoring.js` runs through the `isLive` filter — so there is no way
to honour it in one count and forget it in another. Two consequences worth stating:
voiding a bonus returns its points to the day's headroom, and voiding the day's only
anchor re-locks the bonus tiles and flips the header's pending figure to its locked
form, which is consistent because none of it has settled yet.

The allowance itself is **derived, not stored**: undo is same-day only, so the voided
completions bearing today's `appDate` *are* today's undos. There is no counter to
drift, and the reset at the day boundary costs nothing.

### 6.8 Grace days — streak insurance

At a day close with no anchor, if the streak is above 0 and the week has an unused grace day
(`graceDaysPerWeek`), the streak **holds** instead of resetting and a `graceDays` row is written.
It is automatic and silent: never offered, never a choice. A held day adds nothing to the streak,
and its bonus points still settle at 0. Grace days do not roll over and are separate from skips.

- At streak 0 nothing is consumed — there is nothing to protect.
- A second miss in the same week resets normally.
- Records bridge a held day, so a 14-day run that survives a miss goes on to 15 rather than
  becoming two runs.
- The next app-day's Now screen says so, in one line, until that day's first anchor lands.

### 6.9 Milestones

`completeTask` returns `milestones`, derived by comparing the world before and after the tap: the
tier rose at the last close (shown on the first completion of the day, because rewards fire on
finishing and never on opening), a weekly quota was hit, the longest streak or best week was
passed, or this is the first Conflagration day ever. Passing a record fires on the day it is
passed, not on every day after.

### 6.7 `app.js` — the clock and the DOM shell

Everything above is pure or storage-bound, which leaves two impure jobs, and `app.js` owns
both and nothing else:

- **the clock** — the single place `Date.now()` is called. It flows into `loadView` and every
  action as an explicit `nowMs`, which is why the engine never needs a fake clock in tests;
- **the DOM shell** — the header/tab/sheet/toast chrome in `index.html`, tab routing, the
  numeric-entry and pool-picker sheets, the export download, the service-worker registration,
  and the `visibilitychange` refresh that settles elapsed boundaries when the app is reopened.

It holds no rules. Every read goes through `loadView()`; every write goes through
the actions in `rollover.js`, i.e. through `withRollover`,
so no user path can act on unsettled state.

---

## 7. Rollover algorithm (`rollover.js`)

Lazy and idempotent. Runs on app open (and on `visibilitychange` → visible, and before any
user action). Never scheduled: no cron, no background job, no push.

### 7.1 Failure lifetime rule

> A Failure incurred during week `W` carries `redeemThroughWeekKey = W+1`. It is **open from
> the instant it is written** until the boundary that ends `W+1`, where it resolves as
> `'expired'`.

At a week boundary this is exactly "tag the new entries with the NEW weekKey, and resolve the
entries belonging to the previous one" — and it extends the same guarantee to mid-week daily
misses. Every Failure is live for the remainder of the week it was incurred in **plus the whole
following week**. See §9.1 for the flag on this.

### 7.2 The walk

```
rollover(now):
  if now <= state.lastProcessedTimestamp:      # backward clock jump — see §8.4
      return unchanged

  boundaries = every day-boundary instant in (state.lastProcessedTimestamp, now], ascending
  for each boundary b:
      D         = the app-day that b closes
      if D <= state.lastSettledAppDate: continue    # already settled — see §7.3
      isWeekEnd = weekdayOf(D) == 'sun'
      tier      = tierFor(state.currentStreak)      # settled at D's START
      anchored  = exists completion c on D where config.tasks[c.taskId].anchor == true

      # ---- 1. settle D's bonus completions (before the streak moves) ----
      headroom = bonusWeeklyCap - bonusPointsAwardedIn(D.weekKey)
      for each unsettled bonus completion on D, in timestamp order:
          if bonusRequiresAnchor and not anchored:
              pts = 0; gateReason = 'anchor-missing'
          else:
              full = round(points * tier)
              pts  = max(0, min(full, headroom)); headroom -= pts
              gateReason = (pts < full) ? 'weekly-cap' : null
          write pointsAwarded=pts, multiplierApplied=tier, settledAt=b, gateReason
          balance += pts

      # ---- 2. daily misses for D ----
      for each daily task T rostered on weekdayOf(D):
          short = max(0, (T.dailyTarget ?? 1) - completionCount(T, D))
          repeat short times as n:
              writeFailure(T, kind='daily', incurredAppDate=D,
                           redeemThroughWeekKey = weekKeyAfter(D.weekKey))

      for each sequence task T rostered on weekdayOf(D) with steps missing:
          writeFailure(T, kind='sequence', penalty=round(T.penalty * missing / steps))

      if isWeekEnd:
          # ---- a. expire the previous cycle's failures: RESOLVE, never delete ----
          for each open failure F where F.redeemThroughWeekKey == D.weekKey:
              F.resolvedAt = b; F.resolvedVia = 'expired'   # permanently unredeemable — §7.4

          # ---- c. quota shortfalls for the week that just closed ----
          for each quota task T:
              repeat max(0, T.target - completionCount(T, D.weekKey)) times as n:
                  writeFailure(T, kind='quota', incurredAppDate=D,
                               redeemThroughWeekKey = weekKeyAfter(D.weekKey))

          # ---- d. target bonuses ----
          for each target task T:
              if completionCount(T, D.weekKey) >= T.target:
                  balance += round(T.targetBonus * tier)
              else:
                  record 'bonus missed' for (T, D.weekKey)   # display only; no Failure

          # ---- e. skips ----
          for each available skip S where S.source=='weekly-grant'
                                      and S.grantedWeekKey == D.weekKey:
              S.lapsedAt = b                     # purchased skips are untouched — §7.4
          grant skipsPerWeek new weekly-grant skips for weekKeyAfter(D.weekKey)
          state.currentWeekKey = weekKeyAfter(D.weekKey)

      # ---- 3. streak LAST ----
      if anchored:                                       state.currentStreak += 1
      elif state.currentStreak > 0 and grace left:       write graceDays row    # held
      else:                                              state.currentStreak = 0
      state.activeTimer = null
      state.lastSettledAppDate = D

  state.lastProcessedTimestamp = now
```

**Ordering is the point.** The first draft wrote quota-shortfall Failures tagged with the
closing week and then wiped that week's Failures in the same pass, erasing them instantly —
and the same bug swallowed every Sunday daily miss, because the final day boundary of a week
*is* the week boundary. Expiring first and tagging new entries forward fixes both. §10 pins a
test to each face of it.

```
writeFailure(T, kind, incurredAppDate, redeemThroughWeekKey):
    balance        -= penalty                       # no floor: down is down
    actualDeduction = penalty
    id = (kind == 'quota') ? 'fail:<T.id>:<incurredWeekKey>:<n>'    # a quota miss belongs
                           : 'fail:<T.id>:<incurredAppDate>:<n>'    # to a week, not a Sunday
    append failures { id, penalty: T.penalty, actualDeduction, resolvedAt: null, ... }
```

### 7.3 Idempotency

Four mechanisms, layered so that no single one carries the guarantee alone:

1. `lastProcessedTimestamp` advances monotonically, so a boundary is enumerated once.
2. Every settlement write uses a **deterministic id** (`fail:jobs:2026-09-03:0`,
   `skip:grant:2026-09-07:2`), so a replay overwrites rather than duplicates.
3. Balance-changing steps are driven off ledger state, and bonus settlement only touches rows
   whose `pointsAwarded` is still `null`, so a banked bonus is never re-awarded.
4. `state.lastSettledAppDate` refuses to settle an app-day twice. This is the only one of
   the four that protects the STREAK, which is derived incrementally rather than from an id.

The whole walk runs in **one IndexedDB readwrite transaction** spanning every world store, so a
crash or a backgrounded tab mid-walk rolls back to the pre-run state and the next open redoes
it cleanly. A partially-settled week is never persisted.

### 7.4 Skips

- `skipsPerWeek` (5) granted automatically at each week boundary.
- **Unused weekly grants do not roll over** — they lapse (`lapsedAt` set, row retained).
- **Purchased skips never lapse.** `skipsRollOver: false` governs `source: 'weekly-grant'`
  only. A Skip Token bought for 250 points persists until it is spent, however many week
  boundaries pass. Spending one costs real points and must not evaporate.
- **Never auto-applied.** Spent manually against a specific Failure entry.
- Spending prefers an available **weekly-grant** skip over a purchased one, since grants are
  use-it-or-lose-it.

**Spending a skip:**
```
spendSkip(failureId):
    F = failures[failureId]
    if F is missing or F.resolvedAt != null: REJECT — no-op       # guard, see below
    S = an available skip, weekly-grant preferred; if none: REJECT — no-op
    F.resolvedAt = now; F.resolvedVia = 'skip'; F.resolvedBySkipId = S.id
    S.spentAt = now; S.spentOnFailureId = F.id
    balance += F.actualDeduction          # exactly what it cost — never F.penalty
```

**The guard is not optional.** Any failure with a non-null `resolvedAt` is rejected, which
covers both an entry already cleared by a skip and one that expired at a week boundary. **An
expired entry is permanently unredeemable** — no code path reopens one, and the one-week
redemption window is exactly what the brief asks for. Both checks run before a skip is
consumed and before any balance change, so a rejected attempt leaves the skip, the failure,
and the balance untouched. Without this, a stale UI list or a double-tap would refund the same
entry twice, or resurrect points from a lapsed one. §10 pins a test to it.

The refund reads `actualDeduction` off the row, never the configured penalty: rows written before
stage 7 may have been clamped by the old floor, and a retune must not change a past refund.

---

## 8. Points and edge cases

### 8.1 Balance

Carries over indefinitely and goes as far negative as neglect puts it. **There is no floor** and no
debt forgiveness: the number climbed out of is the real one.

### 8.2 Points are a score

There is nothing to spend them on. `balance` keeps its name in the data — renaming a persisted
field to chase a UI label would be churn for nothing — but every screen calls it **Points**,
because nothing is being spent. The number is a scoreboard rather than a wallet.

Validation **rejects a `shop` key outright** (§3). A config carrying one was written for an
older build, and booting it would put an economy on screen that is not the one in the file.

### 8.3 Multi-week catch-up

Boundaries settle strictly oldest-first, each week reading only its own `weekKey` counts, so
three weeks of absence settle as three independent weeks rather than one merged blob. Inside
that same pass, week `W`'s failures are written tagged `W+1` and then expired at the boundary
ending `W+1` — so after a long absence only the most recent cycle's entries are still open.
The balance hits all applied; the *opportunity to redeem* the older ones is gone. That is the
intended shape of the system, and the History view labels those entries `expired` so the user
can see exactly what lapsed.

### 8.4 Device clock changes & DST

- All boundary math is recomputed from the raw UTC instant on every run via `Intl`. No offset
  is ever persisted, so a CST↔CDT transition needs no migration.
- **Backward clock jump** (`now < lastProcessedTimestamp`): the walk enumerates nothing and
  `lastProcessedTimestamp` is left alone. Nothing is undone, no failure is re-written, no
  balance moves. When real time catches back up, the walk resumes from the same pointer.
- **Forward clock jump** (manual clock change or a long absence — indistinguishable, by
  design): treated as elapsed time and settled normally. A user who jumps the clock forward a
  month settles a month of misses. Accepted: there is no way to distinguish this from having
  genuinely not opened the app, and the system is for one honest user.
- The 02:00 boundary colliding with the US DST transition hour is handled by the fixpoint
  conversion in §5; no app-day is skipped or double-processed.

### 8.5 Completion after the day boundary, before the app is reopened

Completions stamp the real wall-clock instant and derive `appDate` from it. Rollover settles
only boundaries strictly at or before `now`. So a 3:00am Tuesday tap is app-day Tuesday, and
Monday's close — which runs at the *same* app-open, before the tap — correctly sees Monday
without it. Order on open is always: **rollover first, then accept input.** A completion can
therefore never be retro-applied to a day that has already closed, and never leaks into the
wrong week's quota count.

### 8.6 Bonus before the day's first anchor, then an anchor later — **recommendation**

**The bonus does pay, and this is not retroactive scoring.** Per §6.4 the bonus was never
scored at tap; it carried `pointsAwarded: null` until day close, at which point the anchor
had landed and the completion settles at full value. Scoring happens exactly once, on final
inputs.

The rejected alternative — score at tap, lock in 0 forever — is defensible on "never rescore"
grounds but creates a perverse incentive to sit on chores until an anchor lands, which is the
opposite of what the system should encourage. Deferring settlement gets the incentive right
*and* preserves the score-once rule. The cost is that the Today view must distinguish
provisional points from banked ones, which it does explicitly.

---

## 9. Resolved decisions & standing notes

**Resolved** (previously open, now settled):

1. **Mid-week failure lifetime — the longer, uniform reading.** "Live for the full week
   following the one it was incurred in" applies to every failure regardless of which day it
   was incurred, so a Wednesday daily miss stays open through the end of the *next* week —
   about 11 days, not 4. The shorter reading is rejected.
2. **Open Tabs sorts by `actualDeduction` descending** — by what a skip actually returns.
3. **`tracker` and `target` are implemented but unused** by the current config.
4. **Rounding.** `Math.round` on multiplied awards (`round(15 × 1.05) = 16`). Penalties are
   integers and never multiplied.

**Standing notes** — consequences of the current config, not open questions:

5. **`launch` is `anchor: false`.** A day whose only completions are launch steps does not count
   toward the streak and gates that day's bonus points to 0.
6. **Config edits mid-week affect the future only.** Recorded awards and deductions are
   historical fact and are never recomputed. Lowering a `target` mid-week means the week closes
   against the new value.

---

## 10. Tests (`node --test`, zero dependencies)

The engine is pure, so the tests import `scoring.js` / `time.js` / `rollover.js` directly and
feed them fixture state and explicit instants.

**Regression tests pinned to the corrections:**

| test | asserts |
|---|---|
| `monday morning after a quota shortfall` | run a week 2 short on `gym`, cross Monday 02:00, then assert the failure log is **non-empty, open, and skip-redeemable** — the exact case the first draft's ordering destroyed |
| `sunday daily miss survives its own week boundary` | a Sunday `jobs` miss is open on Monday morning, not swallowed by the same-instant week close |
| `failure expiry resolves, never deletes` | after two week boundaries the entry has `resolvedVia: 'expired'` and is still present in `getAll()` and in the export |
| `no floor` | the balance passes −1000 unclamped and a skip refunds the full penalty |
| `expired entries are unredeemable` | expire an entry across two week boundaries, then `spendSkip` on it: rejected, balance unchanged, no skip consumed |
| `double-spend rejected` | `spendSkip` twice on the same open entry: second call rejected, exactly one skip consumed, refund applied once |
| `pending excludes settled balance` | today's unsettled bonus completions are absent from `state.balance` and present in `pending` at the day-start tier |
| `pending is gate-aware` | with no anchor completed today the figure reports `locked`; after an anchor lands the same completions report as ordinary pending |
| `failure grouping key` | two same-task entries with different `actualDeduction` (a legacy clamped row, a partial launch) render as two groups, never one |
| `purchased skip survives, granted skip lapses` | across a week boundary: `source:'purchase'` still available, `source:'weekly-grant'` has `lapsedAt` |
| `bonus settles at day close` | pays full when a later anchor lands the same day; pays 0 with `gateReason:'anchor-missing'` when none does; partial with `'weekly-cap'` at the cap edge |
| `streak lag` | points earned on the 10th consecutive day use the day-start tier, not Burning |
| `idempotency` | two consecutive rollovers from identical input produce byte-identical state and ledgers |
| `multi-week catch-up` | 23 days of absence settles each week independently; only the last cycle's failures remain open |
| `dailyTarget > 1` | a `dailyTarget: 3` task completed twice awards 2× points and writes exactly 1 Failure |
| DST | the spring-forward and fall-back Sundays each produce exactly one day boundary |
| config validation | a stated penalty that is not `round(points * penaltyRatio)` throws |

Run: `node --test tests/`

---

## 10.5 The Info tab

Two things, and no reference material — the rules belong in the behaviour.

**The daily quote.** `quotes.json` holds `[{ text, by }]`. The quote is
`quotes[days since 1970-01-01 of the app-day mod length]`: the same all day, a different one
tomorrow, and the whole list before any repeat. "Another" steps forward in memory only, so it
never changes tomorrow's. Add quotes at the end of the file.

**To-dos.** Adding and editing happens in the bottom sheet, because the tab repaints on a timer and
an inline form would lose what was being typed. Limits come from `config.customTasks`. Active
to-dos also appear on Today under the standing tasks; finished ones move to a Done list here and
are never removed. There is no delete — repurpose one by editing it.

---

## 10.6 Records — the ratchet that replaced spending

With nothing to buy, the thing worth chasing is a number that only moves when you beat it.
History opens with four cards, all **derived from the ledger on read and stored nowhere**:

| card | derivation |
|---|---|
| **Longest streak** | the longest unbroken run of anchored app-days, with the tier it reached |
| **Longest Conflagration** | the longest run of consecutive days spent **at** the top rung. A 10-day streak contributes `10 - 7 + 1 = 4` such days, not 10 |
| **Best week** | the highest **net** week: earned − penalised + refunded, so a big-earning week that also took a beating does not win |
| **Current streak** | and the gap, stated plainly: "1 short of best", or marked as a record when it ties or passes |

Storing these would mean maintaining them at every write, and they would drift the first time
a completion was voided or a backup restored. A single pass over a ledger this small is
cheaper than that correctness risk. Voiding a day inside a run splits it, and the record drops
accordingly — which is the honest answer.

---

## 10.7 The Schedule tab

`schedule.json` is authored data, read at runtime and network-first in the service worker,
exactly like `config.json`. Nothing about the day is hardcoded.

**"Today" means the app-day.** At 1am on a Tuesday you are still inside Monday's app-day, so
Monday's blocks are shown — they are the ones you are still living. This is the same boundary
the rest of the app settles on, and `tests/schedule.test.js` pins it at 01:00, 01:59 and 02:01.

**24+ notation.** A block ending `24:30` is 12:30am the next morning and `25:30` is 1:30am.
Times are kept as minutes from the labelled day's own midnight, so `24:30` is simply `1470`
and sorts after `23:00` without special-casing; the absolute instant is resolved through the
zone, so DST is handled by the same code as everything else.

The tab renders a vertical timeline: past blocks dimmed, the current block raised with an
accent border and the time left in it, future blocks plain, and a now-line between them. A gap
between blocks is named rather than left blank — *"Open until 11:30pm — Apply for jobs"*. It
re-evaluates every 30 seconds while visible, and immediately on focus or visibility change,
because a tab left open goes stale by doing nothing at all. Days can be stepped through in
either direction, but the tab always reopens on today.

---

## 10.8 Now — the one next action

`now.js` picks one card, in this order:

1. a **running timer** → its task, with elapsed time and Done;
2. the **active block's** task, if incomplete;
3. the **highest-point incomplete anchor** whose `scheduleBlock` has passed;
4. the **next upcoming block** that has an incomplete task, as "Next up at 3:00";
5. anything else still required today (in practice `launch`, which is not an anchor);
6. **done** — the streak and the tier.

**Which task a block belongs to.** A `daily` or `sequence` task owns the block starting at its
`scheduleBlock`; otherwise a block belongs to the task whose id is the block's category. A quota is
matched by category *only*, because quotas have rest days: Wednesday's 07:00 walk starts at the gym's
`scheduleBlock` and must not read as gym. A task with no block today is resting and never nags.

**Complete** for a quota means done once today, or its week is met. `ccna` has two blocks and
`dailyCap: 2`, so its second block asks for a second session.

The Start button stores a timestamp. "5 minutes in — you can stop here" appears at 5:00. Stopping
records nothing.

**Switch** is for waking late or doing things out of order. It opens a sheet of everything still open
today, to-dos included, and picking one starts its timer at once. It works mid-timer too: the old clock
is dropped, as free as Stop. The card itself still shows one thing. A sequence is started once and then advances with one button per step.

**The transition line** sits in the pinned header on every tab: "CCNA — labs · 34 min left" or
"Job applications starts in 12 min", refreshed every 30 seconds and on focus. It changes colour ten
minutes before a block ends and again five minutes before the next begins.

**Web push was considered and left out.** It works for installed PWAs on iOS 16.4+, but only when a
server sends it; iOS has no way for a PWA to schedule a local notification. This app has no server.

---

## 10.9 The tier layer

One canvas behind the tier, on every tab, driven by `fx` and `color` from config:
`none · spark · ember · flicker · flames · roar · storm · raging`. It stops when the document is
hidden, and after 60 idle seconds unless a timer is running. It is capped at 60fps and sheds
particles when frames run long. Under `prefers-reduced-motion` it paints one static gradient in the
tier colour and never starts a loop. A tier-up plays a burst under 800ms.

---

## 11. UI

Single page, six sections — **Now · Today · Schedule · Info · History · Open Tabs** — with a
thumb-reachable bottom tab bar, always opening on Now. Now and Today lead with the **tier**, which is the largest element on the
screen and the main motivational surface: name, current multiplier, and the ladder line
("1 more day to Blaze", or "Day 12 · 1.60x · +0.02 tomorrow" on the open-ended rung). Each
rung is tinted from its config colour and escalates in intensity — Cold is flat and unlit,
Conflagration is a full fire. Other tabs show the tier small, over the same
animation. Each time the app is opened or comes
back from the background the tier name types itself out (not under reduced motion), and on Now
the next line of `config.greetings` then types beneath it in white neon, cycling through the whole list;
leave the key out for no greeting. The position is an open-count in `localStorage`, not a record.

The page itself never scrolls: `#app` is exactly one screen tall, `.scroll` is the only scroller,
and the tab bar is its last row rather than `position: fixed`. An installed iPhone app reports a
viewport that is too short by a different amount per page, which moved a fixed bar about.

Pinned beneath it (except on Now, which shows no points) sit the **points** (never "balance"), today's pending bonus — `+29 pending` once an
anchor has landed, `+29 locked` before one has (§6.5) — the streak, available skips, grace days, and the
record standing: "best 18", or "record" when the current run ties it. A broken streak is
stated, not scolded.

**Today** — the roster for the current weekday, tap to complete.
- The pending/locked figure sits next to the balance with its caveat in plain words. The anchor
  gate is shown as fact, not estimate; only the weekly cap remains an estimate, with remaining
  headroom shown (§6.5).
- `dayLabels` rename a task per weekday (`focus` reads "Film & script" on Monday). No scoring effect.
- A finished row collapses and moves to a compact "Done today" group with its undo.
- `ccna` after its first session reads "Study again today for +15".
- To-dos sit in their own group under the standing tasks.
- Roster membership is **visibility only** — weekly quota and target counts include completions
  made on any weekday.
- Progress chips: `gym 3/5`, `stream 2/4`, `jobs 0/1`.
- Bonus tasks are **locked-but-tappable** before the day's first anchor: a dashed tile with a
  `LOCKED` badge and the reason on it ("settles at 0 until an anchor lands"), above a notice
  explaining that the tap is still recorded and pays in full once an anchor arrives. The
  section heading carries the remaining weekly bonus headroom.
- The weigh-in step opens a numeric-keypad input for the value.
- `chore` taps open the pool picker (Clean room / Fold clothes / …).

**Schedule** — see §10.7.

**Info** — see §10.5.

**Open Tabs** — things left undone, not verdicts. Open entries **grouped on `(taskId, penalty,
actualDeduction)`**, sorted by what a skip returns, at most three rows with the rest behind
"+ 7 more". Each row leads with the redeem button; no red anywhere. Empty is one plain line. The tab
carries no count badge, because Now shows no remaining count. Missed weekly targets are still
recorded and exported but no longer listed.

**History** — records, points over time with the total owed across open tabs stated once, completions
by week, weight chart (inline SVG, no library), closed tabs, and **Export all data as JSON** —
a day-one feature that dumps every completion, failure, redemption, skip, and weight entry ever
recorded, every to-do and grace day, plus the `state` row and the config snapshot in use, via a `Blob` + share/download.

---

## 12. Dev tool — week simulator (`js/devtools/weekSimulator.js`)

A command-line tool that builds an in-memory world, replays a hypothetical week through the
**same pure engine** the app uses — day closes, week close and all — and prints the result:

```
$ node js/devtools/weekSimulator.js              # the built-in example
$ node js/devtools/weekSimulator.js lazy.json    # your own scenario
$ node js/devtools/weekSimulator.js --week 2026-09-07 lazy.json

Week 2026-09-07 → 2026-09-14
  earned        +150   (quota 30, daily 120)
  penalties     -310   (jobs x3, weight x3, pray x3, class x4, gym x3, content x5)
  bonus         +0     (cap 120, headroom left 120)
  missed        Stream 0/4 (forfeited 40), Study for Classes 0/5 (forfeited 30)
  multiplier    ended no tier 1x on a 1-day streak
  NET           -160   balance 0 → -160
```

A scenario is a terse `{ "mon": ["gym", "jobs", "stream"], "tue": [...] }` map; an entry may be
an object for repeats or values — `{ "task": "chore", "times": 3 }`,
`{ "task": "weight", "value": 183.2 }`. Retuning `config.json` and re-running takes seconds
instead of a week. `simulateWeek()` and `formatReport()` are exported separately, so the numbers
are testable without parsing the printout, and because it calls `scoring.js` directly it cannot
drift from what the app actually does.

---

## Review checklist

All previously open questions are resolved (§9.1–9.4). Nothing is blocking; the two standing
notes (§9.5, §9.6) are informational. Ready to build on approval.
