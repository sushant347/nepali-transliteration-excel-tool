# Project Upgrade Plan

Goal: turn this Nepali writing and transliteration app into a reliable, polished portfolio project. Work is split into reviewable chunks so another developer can continue from this file.

## Chunk 1 — Translation and export correctness

Status: implemented and validated.

- Keep exact Nepali romanization overrides ahead of fuzzy phonetic alternatives (for example, `Butwal` should offer `बुटवल`, not `बुत्वल`).
- Remove the raw Roman/English input from the suggestion list. Suggestion choices should be usable Nepali output.
- Add a small, explicit English-to-Nepali word and phrase dictionary. It covers common greetings, pronouns, places, and everyday terms. Unknown words still use phonetic transliteration where possible.
- Translate common phrases as a unit where word-by-word translation would be unnatural (`good morning`, `how are you`, `I love you`).
- Export user content and intentional formatting, not the unused default editor grid. Clear authoring timestamps from workbook properties and use a stable filename.
- Existing drag-to-select range behavior is already present in the spreadsheet editor. Keep it intact while later work improves interaction reliability.
- Rebuilt the Windows installer with the corrected backend and frontend.

Acceptance checks:

- `Butwal` resolves to `बुटवल` with no fuzzy `बुत्वल` alternative.
- `good morning` resolves to `शुभ प्रभात`; `I love Nepal` resolves to a Nepali phrase.
- Suggestion menus contain Nepali script, not the raw query.
- A one-cell Excel export contains that cell without a timestamp, author, row-number, or column-label content.

Validation completed: backend API tests (10 passed), frontend interaction tests (5 passed), Django system check (clean), PyInstaller bundle build (successful), Electron Windows installer build (successful), and a live request to the bundled API (`Butwal` returned only `बुटवल`).

## Chunk 2 — Translation mode and language data

Status: implemented and packaged; full language review remains open.

- Moved language mappings to versioned `backend/api/data/lexicon.v1.json`, documented the schema and source, collapsed duplicate keys, and ensured separate Roman and English mappings can intentionally share an input spelling.
- Added `GET /api/translate/` for meaning-based English-to-Nepali lookup. It preserves unknown words and reports them instead of silently making up a translation.
- Added an explicit mode selector in both spreadsheet and Word editors: Roman Nepali by sound, or English by dictionary meaning.
- Added common phrase translations, case/punctuation/mixed-script handling, and tests for `school`, `cat`, `green`, `good morning`, `I love Nepal`, and unknown words.
- Included the JSON lexicon in PyInstaller and confirmed the frozen API returns `स्कूल` in Roman mode and `विद्यालय` in English mode.

Validation completed: backend API tests (13 passed), frontend interaction tests (7 passed), Django system check (clean), production frontend build (successful), PyInstaller backend build (successful), and frozen API mode check (successful).

Still required before claiming professional translation quality: have a fluent Nepali speaker review the 88 English word entries, 8 English phrases, and important Roman overrides. The current English lexicon is a starter dictionary, not sentence-level machine translation. Keep that limitation visible until a reviewed dictionary or a properly licensed MT engine is added.

## Chunk 3 — Spreadsheet editor reliability

Status: in progress; formula evaluation hardening and invalid-edit recovery implemented. Spreadsheet interaction audit still remains.

Completed in this chunk so far:

- Replaced dynamic JavaScript evaluation of spreadsheet formulas with a small arithmetic parser supporting `+`, `-`, `*`, `/`, parentheses, decimals, unary signs, and Nepali digits. It does not execute arbitrary JavaScript expressions.
- Invalid formulas are rejected on Enter/Tab and during export. Clicking another cell now keeps focus on the invalid formula so the user's edit is not lost.
- Excel export treats formula-looking text as literal content.
- Added regression coverage for Nepali-digit formula precedence and for retaining an invalid formula in its cell.
- Rebuilt the Windows installer after this frontend change: `frontend/release/लिपिAI Setup 1.0.0.exe`.
- Moved `.xlsx` import into Django/openpyxl so blank-cell fonts, fills, borders, alignment, merged ranges, and custom column widths are preserved. The API rejects non-XLSX files, uploads above 12 MB, expanded archives above 64 MB, and worksheets above 250,000 cells.
- Import now reports progress and server validation errors; the editor only adds an undo snapshot after the server accepts the workbook, so a failed import leaves the current sheet unchanged.
- Added tests for styled blank-cell import, merge metadata, malformed imports, blank-cell export styling, and merge/unmerge interaction.
- Column resizing now snapshots history so its width change can be undone; added a drag-resize then undo regression test.
- Arrow navigation no longer references removed constants; Shift+Arrow extends the range, and row/column counts are included in undo snapshots so structural edits revert correctly.
- Added regression tests for Shift+Arrow selection and undoing row/column insertions.
- Paste now allows a single value into a merged cell's top-left, but cancels a multi-cell paste that crosses existing merged ranges before recording history or applying partial data. Added a regression test that verifies the successful single-cell case, cancellation, and undo integrity.
- Drag selection now scrolls the sheet when the pointer reaches its horizontal or vertical edges and continues selecting the cell moving under the pointer; added an interaction check for both scroll axes.
- Export failures now show the API detail when available and retain the unsaved state; added coverage that confirms the committed sheet data stays available after failure.
- Added an actual backend export-then-import XLSX round-trip test for Nepali text, blank styled cells, merges, and column widths.
- Removed the browser `xlsx` parser and its production vulnerabilities; updated Axios. Legacy `.xls` files now receive a clear message to save them as `.xlsx` first.

Validation so far: frontend interaction tests (19 passed), backend API tests (22 passed), production frontend build successful with a 299 kB main JS bundle and no chunk-size warning, and production dependency audit reports zero vulnerabilities. The frozen backend passed earlier live health, transliteration, styled-XLSX import, and HTTP export→import round-trip checks, including formula-like literal text, blank formatting, merges, and column width. The clean `build_app.bat` path completed successfully, producing `frontend/release/लिपिAI Setup 1.0.0.exe` (104,878,285 bytes; 2026-12-05 22:24 local time). The packaged backend contains the declared `indic-transliteration==2.3.82`. The packaged `main.js` contains health polling, the startup timeout, the awaited export-before-close flow, and disabled renderer Node integration. The installed Electron app had previously opened the chooser and `/api/health/` returned `{"status":"ok"}`; editor workflows through the newly rebuilt package are still unverified.

Next task:

1. Complete the installed-app smoke check for Roman input, spreadsheet import/export, and DOCX import/export. The chooser and packaged backend health are verified; actual editor workflows through Electron are not.
2. Add a real formula round-trip check. Multiple-sheet import is already tested and intentionally reads the first worksheet.
3. Verify the backend startup failure dialog by launching a controlled build with an unavailable backend, then restore normal launch behavior.
4. Begin Chunk 4: audit DOCX formatting round trips, accessibility, responsive layout, and draft recovery.

Definition of done: spreadsheet interaction works by mouse and keyboard, exports preserve intentional layout, and imported workbooks round-trip without loss of supported features.

## Chunk 4 — Word editor and accessibility

Status: DOCX import bounds, supported-format round trips, and local draft recovery implemented; UI recovery and accessibility audits still need verification.

- Audit DOCX import/export for supported formatting, tables, merged cells, page breaks, and Unicode fonts.
- Make controls keyboard accessible, label dialogs and editor regions, and check color contrast and responsive layouts.
- Preserve drafts across accidental app closure and offer a recoverable unsaved-work flow.

Implemented in this chunk:

- DOCX import now accepts `.docx` only, caps compressed uploads at 12 MB, validates ZIP document parts, rejects archives over 10,000 entries or 64 MB expanded, and returns a clear error for corrupt input.
- Added a DOCX API export→import test for Nepali headings, bold/italic/underline, paragraph alignment, bullets and numbering, page breaks, tables, and vertically merged cells.
- HTML-to-DOCX export now applies `rowspan` and `colspan` to Word table merges, with span bounds limited to the 63-column Word table maximum.
- Word editor content is auto-saved to local browser storage; the editor offers a Restore/Discard dialog on relaunch. Draft serialization excludes editor-only resize handles and automatic page breaks.
- Word edits now participate in the Electron unsaved-work prompt. Successful exports clear draft and dirty state; “Don’t Save” deletes the local draft; a failed save keeps the window open.
- Generated a branded blue book icon with a standard-library Python script; Electron Builder now resolves it and release metadata is set.
- Rewrote `build_app.bat` to use the pinned project environment and locked npm dependencies without global process termination or recursive cleanup. Replaced the stale README with architecture, limits, setup, test, and release instructions.
- Updated the PyInstaller pin to 6.20.0 to match the version used by the validated environment; updated `indic-transliteration` to its declared 2.3.82 before rebuilding.

Validation: backend API tests (22 passed), frontend interaction tests (19 passed), `node --check main.js`, production dependency audit (0 vulnerabilities), and full `build_app.bat` run succeeded. Full npm audit still reports 24 vulnerabilities in development/build dependencies; safe semver fixes reduced the previous count, but clearing the remainder needs major upgrades to Vitest and Electron Builder and should be handled as a tested toolchain chunk. DOCX draft recovery and keyboard/screen-reader behavior have not yet been exercised through the desktop UI.

Definition of done: the main workflows are usable without a mouse, common DOCX formatting survives round-trip, and unsaved content is recoverable.

## Chunk 5 — Release and portfolio readiness

- Electron polls the packaged backend health endpoint for up to 20 seconds before opening the UI, and shows a startup dialog if the backend fails. Node integration is disabled in the renderer, and dirty-work export is awaited before close.
- The branded Windows installer builds successfully through the project script, but its editor workflows have not been exercised from the newly rebuilt installer or a clean Windows account.
- Review production Django settings, API input limits, error handling, and local database/resource paths for the packaged app.
- Add screenshots, sample files, a short demo script, and fresh-account install verification; architecture, setup, and supported-language limits are now in the README.
- Upgrade vulnerable development/build dependencies in a dedicated chunk; `npm audit --omit=dev` is clean, while full npm audit reports 24 dev-tool vulnerabilities requiring major version changes.

Definition of done: a fresh clone follows the documented build steps, the installer works on a clean Windows account, and the README provides clear evidence and limitations suitable for a CV reviewer.

## Latest status (supersedes earlier counts above)

- Backend: 24 tests passing. Frontend: 35 tests passing across API, spreadsheet helpers, Word editor, and spreadsheet components.
- Spreadsheet pure helpers now live in `frontend/src/utils/sheetHelpers.js` with unit tests; `Translator.jsx` is smaller. `WordEditor.jsx` and `views.py` are still candidates for splitting.
- GitHub Actions CI added. Packaged-app smoke test confirmed: backend starts, window opens, second instance exits.
- Still open: Electron end-to-end UI tests, accessibility audit, clean-account install test, ESLint/Prettier, configurable backend port, 24 dev-dependency advisories, fluent-speaker lexicon review.

## Handoff commands

From the project root on Windows:

```powershell
.\.venv\Scripts\python.exe backend\manage.py test api
cd frontend
npm test -- --run
```

Start the development app in two terminals: backend with `.\.venv\Scripts\python.exe backend\manage.py runserver`, frontend with `cd frontend; npm run dev`.

## Immediate next handoff

1. Launch the newly rebuilt `frontend/release/लिपिAI Setup 1.0.0.exe` (or its `win-unpacked` app) and use the UI to verify Roman transliteration, spreadsheet `.xlsx` import/export, and Word `.docx` import/export. Previous chooser/health evidence came from an already installed build, not this new artifact.
2. In Word mode, type content, restart, restore the local draft, and test both Export and “Don’t Save” from the Electron close prompt. Verify the failed-export path leaves the window open and the draft intact.
3. Test startup failure messaging when the backend executable is unavailable. Add clean-account install verification and accessibility/keyboard checks.
4. Add a real Excel formula import/export behavior test, then tackle the 24 development dependency advisories through deliberate major-version upgrades. Keep the starter dictionary limitations visible until a fluent Nepali reviewer checks its 88 words, 8 phrases, and important Roman overrides.

Spreadsheet paste, auto-scroll, safe formula parsing, merge/style/column-width round trips, first-sheet selection, DOCX supported-format round trip, and API import limits have automated coverage. Keep edits in reviewable subchunks and update this plan with each result.

The startup traceback `ModuleNotFoundError: No module named 'indic_transliteration'` comes from `backend/api/utils.py`. `indic-transliteration==2.3.82` is declared in `backend/requirements.txt`; for a source checkout, install requirements in the same Python environment used to launch Django. The frozen backend was rebuilt with required dependencies and lexicon data, then its API was verified live. If the traceback reappears in the installed app, rebuild/reinstall and inspect the PyInstaller bundle before changing transliteration logic.
