# Architecture

Source of truth for the layering, isolation model, private extension point, decisions and known limits of this framework. Setup, configuration and commands are in [`README.md`](../README.md); working rules for Claude Code are in [`CLAUDE.md`](../CLAUDE.md); AUT facts are in [`infra/conduit/README.md`](../infra/conduit/README.md). A rule is written in one place only.

## Layering

```
config  <-  utils  <-  data  <-  api / components  <-  pages  <-  fixtures  <-  tests
```

Each layer may import only from layers to its left. `eslint.config.ts` enforces this per directory, and `npm run verify:lint` checks that the rules keep firing. The same map, and the Playwright test rules, apply to `private/src/<layer>` and `private/tests`, through the `@uat/src/<layer>` aliases.

| Layer | Contains | Not allowed |
|---|---|---|
| `src/config` | env loading and validation (zod), Playwright project wiring | anything above it |
| `src/utils` | small pure helpers | anything above it |
| `src/data` | factories that build unique test data | anything above it |
| `src/api` | thin `APIRequestContext` clients, zod-validated responses | UI, assertions on behaviour |
| `src/components` | scoped by a root `Locator`: locators, `verify*`, atomic actions | page knowledge |
| `src/pages` | compose components; locators, `verify*`, atomic actions | business flows (e.g. `login(user, pass)`) |
| `src/fixtures` | inject pages, components, clients and data; API teardown | business assertions |
| `tests` | call actions one by one, each inside `test.step` | `new` page objects, raw locators, importing `@playwright/test` |

Only `src/fixtures` and `tests/unit` import `@playwright/test` freely. Other core layers import types only, and components/pages may also import `expect` for web-first `verify*` methods.

Locator priority: `getByRole` > `getByLabel` > `getByTestId` > `getByText` > CSS. XPath is a last resort. Any CSS or XPath locator carries its reason in the commit message.


## Test isolation

- A worker fixture registers a unique user through the API, signs in once through the UI and saves `.auth/<aut>-<parallelIndex>.json`. The browser, the API clients and teardown all act as that user.
- Every test creates its own data through the API with unique values and removes it in fixture teardown, tolerating data the test already deleted.
- No order dependence, no shared mutable state, no `waitForTimeout`. Flakiness is fixed at the root, never with timeouts or retries. CI retries once only to report flakes.


## Private extension point

`private/` is gitignored and is its own git repository, cloned into place for testing a private application. It mirrors the `src/` and `tests/` layout, imports the core one way only (`private -> core`), and is reached through the `@uat/*` alias. Playwright registers its projects only when `private/` exists and `AUT=uat`. Its settings belong in `private/.env`; `npm run test:uat` loads it with `node --env-file`, which works the same on Windows and macOS; append Playwright options after `--` (`npm run test:uat -- --repeat-each=5`). Tests that change shared records are tagged `@mutating`: every e2e project skips them, and only `npm run test:uat:mutating` runs them, in its own `uat-mutating` project with one worker. A root `.env` containing only `AUT=uat` makes every other entry point (`npx playwright test`, the VS Code extension) load `private/.env` too; `AUT` from the shell wins over that file.

Leak protection:

- ESLint forbids core code from importing `@uat/*` or `private/`.
- `npm run guard` (pre-push and CI) fails if `private/` or an env file other than `.env.example` is tracked, or if tracked text matches `scripts/guard.denylist.txt` merged with `private/guard.denylist.txt`. It also scans the added lines of every commit not on a remote yet, so a term added and removed again before a push still fails it.
- CI runs on a clean clone without `private/`, plus gitleaks.
- `npm install` (`prepare`) points the `private` repo's `core.hooksPath` at `scripts/private-hooks`, whose pre-commit runs `npm run typecheck`, ESLint on all of `private/`, cspell (`cspell@10.4.0` through `npx`, with `private/cspell.json`) and `npm run test:uat:unit`; its pre-push runs `scripts/private-guard.mjs` (D22); without `private/`, or outside a git checkout, it is skipped.


## Porting a page from an older suite

A script from an older tool is a list of intended actions, not a description of the page: it can miss clicks, and its locators reflect another tool's view of the DOM. Port from the real page.

1. Read the old script and list every action, including each confirmation and each submit inside a dialog or panel. A form that is filled but never submitted is a missing step, not a quirk to copy.
2. Take locators from the real page: `npx playwright codegen <url>` on a machine that reaches the AUT, or the page snapshot in `error-context.md` from a first run. Never copy an old XPath or CSS selector without checking it against that snapshot.
3. Before writing the page object, answer for each element:
   - Is it a link or a button? An action shown as a link is still the user's "button".
   - Does a button show only an icon? Its accessible name is the icon, so locate it by `title`.
   - Is a popup a library alert (often reused in place and faded out rather than removed), a modal dialog, or a section of the page without `role="dialog"`?
   - Does a confirmation open a second, result popup, and what does it say?
   - Is a date or month field a native `type="date"`/`type="month"` input? `fill()` then needs the ISO value.
4. A first run that fails is read from its snapshot and trace, not by re-reading the old script.

## Decisions

A change to layering, a new dependency, a shared fixture or contract, or a lint/guard rule adds a row here with context, decision and enforcer. "Review" means no tool enforces it.

| # | Decision | Context | Enforcer |
|---|---|---|---|
| D1 | Playwright built-ins first; no custom reporters, retry or wait utilities, logging wrappers | YAGNI; custom code only when a built-in is proven insufficient, with the reason stated | Review |
| D2 | Exact version pins; TypeScript held at 6.0.3 | `.npmrc` sets `save-exact`; TypeScript stays at 6.0.3 because of the typescript-eslint peer range | `.npmrc`, `package.json` |
| D3 | Window size: `--window-size=1920,1080` with `viewport: null` in `src/config/projects.ts` for headless; CDP `Browser.setWindowBounds` in the `page` fixture of `src/fixtures/base.ts` for headed | Headless ignores `--start-maximized` and falls back to 800x600. On Windows `--window-size` wins over `--start-maximized`, so headed runs opened large but not maximized. The config cannot see `--headed`, and overriding `launchOptions` on headless forms a fixture cycle. Source: commits `46757d8`, `6fca330` | `tests/unit/config/projects.spec.ts` pins the arguments; the CDP path is review only |
| D4 | One user per parallel worker, created through the API; session saved to `.auth/<aut>-<parallelIndex>.json`; teardown through the API tolerating data already deleted | Parallel safety without shared mutable state | Fixtures; `npm run test:stability` |
| D5 | API responses are validated against zod contracts (`src/api/conduit/schemas.ts`) | A contract drift fails at the client, not deep in a test | API suite; clients take a zod schema (`src/api/http-client.ts`) |
| D6 | CI retries once, only to report flakes; `forbidOnly` in CI; CI keeps trace and video for every failure (`retain-on-failure`); local runs (Mac and the company laptop) record trace and video of every test (`on`); video is 1920x1080 with the current action and `test.step` title drawn in (`video.show`); screenshot on failure | Flakiness is fixed at the root, never hidden by retries. `on-first-retry` recorded no trace outside CI, where retries are 0, so local and UAT failures had none. Local runs are also watched and demonstrated, so a passing run needs its recording too; CI keeps only failures to save artifact space. Without `size` the video is scaled down to fit 800x800. The action overlay prints every typed value, the UAT password and `.env` data included (owner accepted, 2026-12-15), so a video, like a trace, never leaves the machine (D19). `test-results/` grows with every local test, and each run clears it. UAT traces contain the typed password: they stay in gitignored `test-results/` and are never shared. `error-context.md` holds no password, but its page snapshot shows the page data (D19), so it is masked before it leaves the company | `playwright.config.ts` |
| D7 | Tests that change shared records carry `@mutating`; default e2e projects skip them; `npm run test:uat:mutating` runs them in a separate project with one worker; mutating tests that depend on each other run in a `test.describe` with `mode: 'serial'`, so a failed first test skips its dependant instead of failing it | Shared UAT records cannot be mutated in parallel | `src/config/projects.ts`, `tests/unit/config/projects.spec.ts`; the serial-group rule is Review |
| D8 | UAT runs through `node --env-file=private/.env`; a root `.env` holding only `AUT=uat` makes other entry points load `private/.env` | `AUT=uat npx ...` fails in PowerShell and cmd | `package.json` scripts |
| D9 | Conduit is built from pinned upstream sources, not a prebuilt image | No prebuilt RealWorld image was multi-arch | `infra/conduit/README.md` decision record |
| D10 | Public repo never holds UAT details; `private/` is its own git repo, reached one way (`private -> core`) | Hybrid goal: public showcase plus company UAT | ESLint, `npm run guard`, gitleaks in CI |
| D11 | `private/` is linted with the core rules: the Playwright test rules for `private/tests`, the layer map for `private/src/<layer>` through `@uat/src/<layer>` | The UAT suite had no Playwright rules and no layering, so `waitForTimeout`, a skipped test or a page importing fixtures passed lint there | `eslint.config.ts`, `npm run verify:lint` (3 private cases, also run without `private/`) |
| D12 | The `private` repo's commits run the core typecheck, lint, cspell and `test:uat:unit` through `scripts/private-hooks/pre-commit`, set by `scripts/setup-private-hooks.mjs` in `prepare` | `simple-git-hooks` installs hooks only in the core repo, so `private/` commits ran no checks | `scripts/private-hooks/pre-commit` |
| D13 | An opening shared by two or more tests in a file, of four or more steps, goes in `test.beforeEach` inside `test.describe`, one `test.step` per action; shorter openings stay in the tests; deeper shared prefixes get a nested `describe`. No navigation fixtures and no flow helpers in `src/`. A long flow needed by spec files in more than one file may be an exported function in a `*-flow.ts` file under `tests/`: it takes pages, clients and data as arguments, wraps every action in its own `test.step`, and holds no `test()` or assertion outside a step. A test whose whole body would be the shared opening stays standalone | Copied openings meant one locator or flow change had to be edited in every test. Fixtures and `src/` helpers were rejected because they move UI flows out of the test layer; a `*-flow.ts` under `tests/` keeps the flow in the test layer and every action visible as a step in the report | Review |
| D14 | A private AUT that keeps its session in `sessionStorage` reuses it once per worker and app through `captureSessionStorage`/`restoreSessionStorage` (`src/fixtures/session-storage.ts`), in memory only. A restore writes once per tab; when the AUT rejects it, `clearRestoredSessionStorage` empties the tab so the UI sign-in that follows cannot pick up the stale session | `storageState` covers cookies, localStorage and IndexedDB, not `sessionStorage`; the Playwright docs restore it with `addInitScript` | `tests/unit/fixtures/session-storage.spec.ts` |
| D15 | `npm run guard` scans the added lines of every local commit not on a remote yet (`git rev-list HEAD --branches --not --remotes`, so a side branch pushed from another checkout is covered) against the same denylist, with fixed diff prefixes and unquoted paths so the user's git config cannot hide a hit; it prints commit, file and pattern but never the line | The tracked-file scan missed company terms in an unpushed commit whose file had since been reworded; pushing would have published them | `tests/unit/scripts/guard.spec.ts` |
| D16 | Every workflow `uses:` is pinned to a full commit SHA with the version as a trailing comment (`<action>@<sha> # <tag>`); local and `docker://` actions are exempt. The comment is the one exception to "no code comments" | A tag can be moved by the action's owner; the comment keeps the version readable and Dependabot updates it | `scripts/guard.mjs`, `tests/unit/scripts/guard.spec.ts` |
| D17 | Dependabot proposes one PR per npm dependency or workflow action, weekly, keeping exact pins (`versioning-strategy: increase`); TypeScript is ignored (D2) permanently, so a TypeScript upgrade is a manual review when typescript-eslint widens its peer range; at most 5 open Dependabot PRs at a time (GitHub's default) | Exact pins aged silently without an update signal (former R4) | `.github/dependabot.yml` |
| D18 | A response the AUT is known to deliver slowly may get a longer timeout on the one web-first assertion that waits for that result, with the reason in the commit; never a global timeout, a fixed sleep or an extra retry. The `uat-e2e` and `uat-mutating` projects get a 60 s test timeout (Conduit keeps 30 s), because one private flow chains a sign-in and several server round trips that a loaded UAT answers in 12 to 14 s each, measured in traces | The rule "never fix flakiness with timeouts" targets hiding races; a server that is slow every time is not a race, and the assertion still fails fast on a real error | Review |
| D19 | `npm run mask:snapshot -- <file>` rewrites the page snapshot of a Playwright error file in place: the names of cells, rows, grid cells, options and list items and the values of textboxes, cells and comboboxes become `<masked>`; every name and value nested under a row, cell or grid cell is masked too (a link with a customer name inside a cell), except column headers; a `/url:` keeps its origin and path but its query and every path segment with a digit become `<masked>`; any run of 6 or more digits (ID, contract and phone numbers) is masked wherever it appears. Labels, headings, `text:` and `generic` lines outside tables, buttons, menu links, the error message and the test source stay. Names written as free text outside a table (a heading or paragraph with a customer name) cannot be told apart from labels and are not masked; the error message is masked only for private env values (D26), so a shared file is still read before it is handed over. Failures are handed over with `npm run error:share`, which writes a masked copy of every `error-context.md` of the last run to the gitignored `shared-errors/` (no traces, screenshots or videos), so masking is the default and not a step to remember | The snapshot of a private AUT shows customer data (names, ID and phone numbers), and the error file is what gets shared for diagnosis; dropping the snapshot would lose the structure and validation messages a fix needs. Masking only the row and cell lines let a customer name in a link inside a cell, record IDs and tokens in `/url:` lines, and ID numbers in headings through | `tests/unit/scripts/mask-snapshot.spec.ts`, `tests/unit/scripts/error-share.spec.ts` |
| D20 | `private/` gets a `uat-unit` project (`private/tests/unit`, `npm run test:uat:unit`), registered only when `private/` exists and linted like `tests/unit`, so private components keep permanent tests | Private components were checked only by throwaway probes in `tests/unit`, which core CI without `private/` cannot run, so a refactor of shared private code had no regression net | `tests/unit/config/projects.spec.ts`, `npm run verify:lint`, private pre-commit |
| D21 | A private test that passes only on the AUT's current data (it expects an empty result, or filters a fixed earlier period) carries the tag `@data-dependent`; when the data changes the test is restored to its intended check, not retagged. `npm run test:uat -- --list -g @data-dependent` lists them | A test bent to today's data hides nothing today but goes stale silently, and the list of such tests must live in the repo, not in someone's memory | Review; listed by the tag |
| D22 | The `private` repo's pre-push runs `scripts/private-guard.mjs`: it fails on a tracked env file other than `.env.example`, a tracked `*.zip`, a tracked path under `test-results/`, `shared-errors/`, `playwright-report/`, `blob-report/` or `.auth/`, and on an unpushed commit that adds the value of any `*_PASSWORD` key of its `.env` (never printed; each value under 6 characters skipped) | The private repo had only a pre-commit and no leak check, while its run output holds traces with the typed password and page data | `tests/unit/scripts/private-guard.spec.ts`, private pre-push |
| D23 | `mssql` 12.8.1 and `@types/mssql` 12.3.1 are exact-pinned dev dependencies; `tedious` (the driver under both) is held at 20.4.3 through `overrides`, because 20.4.4, the release npm would pick without it, was younger than 14 days on 2026-12-10; the override goes once a newer `tedious` is 14 days old (20.4.4 on 2026-12-15). Only `private/` code reads SQL Server; core code never imports `mssql` | A private test needs values that its AUT keeps only in a SQL Server database | `npm ls tedious` (20.4.3 only), review |
| D24 | `private/src` gets the core `data` and `api` layers with the same rank: `config <- data <- api/components <- pages <- fixtures`. Private data builders are plain functions without Playwright; private api clients (e.g. SQL Server reads) may use Playwright types only and never pages; components never import api; private e2e tests reach api clients only through fixtures | Private tests started to need generated test data and reads from the AUT's back end, and putting either in components or pages would break the layering | `npm run verify:lint` (private data/api cases), `eslint.config.ts` |
| D25 | A change to `eslint.config.ts`, `scripts/`, `tsconfig.json`, `playwright.config.ts` or `src/config` passes the CI quality steps (`typecheck`, `lint`, `verify:lint`, `guard`, `test:unit`) in a clean worktree without `private/` before it is pushed; `verify:lint` cases that touch private modules use `import type` only; after a push, `gh run list` confirms CI | Local gates always see `private/`, CI never does: two `verify:lint` cases that leaned on private files passed locally and kept CI red for five pushes | Review; `gh run list` |
| D26 | `npm run error:share` also masks every value of the env files named by `--mask-env` (the npm script names `private/.env`) anywhere in the shared file, error message, `Locator:` line, expect diff and snapshot included, as `<env:KEY>`; a value written `code - name`, or a list with `;` or `\|` separators (`a\|b; c\|d`), is also masked part by part (`<env:KEY#1>`, `<env:KEY#2>`, numbered in order); a value counts only with at least 3 characters and outside a longer word or number, longest first; the `AUT` key and the values `true`/`false` are kept, because they are not private and appear in every file; a missing env file is logged and skipped. `mask:snapshot` stays snapshot-only | The error message quotes the test data the private tests type or expect (search keywords, dropdown labels, codes) and D19 left it unmasked; blanking the error section would lose the app texts in expect diffs that a fix needs | `tests/unit/scripts/error-share.spec.ts` |

## Risks and limits

- R1: one browser (Chromium) by decision; cross-browser defects are not detected.
- R2: the public suite is small and runs against a demo app. It proves the architecture, not scale.
- R3: `playwright.config.ts` configures no sharding, so wall time grows with the suite per worker pool.
- R5: the CDP maximize path (D3) is Chromium-only and not unit-tested.
- R6: UAT cannot run in CI because it sits behind the VPN; a self-hosted runner is out of scope.
- R7: some rules rely on discipline, not tools: `test.step` wrapping of every action, core changes found on UAT going to this repo first, the porting checklist above, and the CI check without `private/` (D25).
- R8: the `private` pre-commit checks the working tree, not the staged index: a partially staged file is checked as it is on disk, and broken uncommitted core code also blocks a `private/` commit.
- R9: mutating tests of a private AUT leave their records behind, because there is no API to remove them; each such record carries a fixed prefix in its data so it can be found and removed by hand.
