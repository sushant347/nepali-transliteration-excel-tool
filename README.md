# लिपिAI — Nepali Writing Studio

लिपिAI is a Windows desktop writing studio for Nepali Unicode text. It combines Roman-to-Devanagari transliteration, a small local English–Nepali phrase dictionary, a paginated document editor, and a spreadsheet editor with `.docx` and `.xlsx` workflows.

> **Translation scope:** Roman mode converts sounds into Devanagari. English mode uses a starter dictionary (88 words and 8 phrases), not a sentence-level machine translation model. Unknown English words remain visible and are reported. Have a fluent Nepali speaker review dictionary entries before relying on them professionally.

## Features

- Live Roman Nepali transliteration with project-specific spelling overrides and selectable suggestions
- Optional English-to-Nepali dictionary mode, including common phrases and explicit unknown-word reporting
- Word-style editor with A4 pagination, basic text formatting, lists, tables, and local draft recovery
- `.docx` import/export for text, headings, inline emphasis, lists, page breaks, tables, and merged table cells
- Spreadsheet editing with cell styles, merged ranges, resizing, keyboard navigation, undo/redo, and safe arithmetic formulas
- `.xlsx` import/export for the first worksheet, including supported cell styles, blank styled cells, merged ranges, and custom column widths
- Local Electron desktop shell with a Django API backend; the shell waits for backend health before displaying the editor

## Translation and file limits

- English mode is dictionary lookup. It does not translate arbitrary sentences or guarantee grammar, context, or tone.
- Roman mode is phonetic transliteration, not spelling correction or translation.
- DOCX images, comments, tracked changes, macros, and advanced page-layout features are not preserved.
- Excel import reads the first worksheet. Legacy `.xls` files must be saved as `.xlsx` first.
- Spreadsheet formulas are limited to arithmetic (`+`, `-`, `*`, `/`, parentheses, decimals, and Nepali digits); this is not an Excel formula engine.
- DOCX and XLSX uploads are limited to 12 MB compressed and 64 MB expanded. XLSX import is also limited to 250,000 cells in the first worksheet.

## Architecture

```text
Electron main process
  ├─ launches the frozen Django API and waits for /api/health/
  └─ opens the compiled React/Vite renderer (Node integration disabled)
       ├─ Word editor and spreadsheet editor
       └─ HTTP requests to the local Django REST API
            ├─ transliteration + versioned local lexicon
            ├─ python-docx import/export
            └─ openpyxl import/export
```

The app sends editor requests to `127.0.0.1`; the included translation dictionary and document APIs run locally. Main project parts:

```text
backend/                 Django API, tests, lexicon, PyInstaller spec
frontend/src/            React editors, styles, API client, interaction tests
frontend/main.js         Electron startup, backend health check, close flow
frontend/scripts/         Reproducible Windows icon generator
build_app.bat            Full Windows installer build
PROJECT_UPGRADE_PLAN.md  Chunk status, validation notes, and continuation tasks
```

## Development setup (Windows)

Use Python 3.13, Node.js 18 or newer, and npm. From the project root:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
cd frontend
npm ci
```

Start the backend in one terminal:

```powershell
cd backend
..\.venv\Scripts\python.exe manage.py runserver 127.0.0.1:8000
```

Start the frontend in another terminal:

```powershell
cd frontend
npm run dev
```

Open the Vite URL printed by the frontend command. The Electron shell is intended for the Windows installer; run it after building the frontend and backend artifacts.

## Verification status

| Check | Result |
| --- | --- |
| Backend API tests (`manage.py test api`) | 24 passing |
| Frontend tests (Vitest, jsdom) | 35 passing |
| Production dependency audit | clean |
| Packaged app smoke test (Windows) | backend starts, window opens, a second launch exits cleanly |

Not yet covered: automated end-to-end UI tests inside Electron, accessibility audits, and clean-account installer testing. CI (`.github/workflows/ci.yml`) runs both test suites and the production build on every push.

## Security notes

The API binds to `127.0.0.1:8000` only. CORS allows the Electron `file://` origin (`null`) and the Vite dev ports so the packaged renderer can call the local API; do not expose the backend on a public interface. Make sure no other program is using port 8000 before launching.

## Tests and checks

```powershell
cd backend
..\.venv\Scripts\python.exe manage.py test api
cd ..\frontend
npm test -- --run
npm audit --omit=dev
```

## Build the Windows installer

From the repository root, run:

```powershell
.\build_app.bat
```

The script installs the pinned backend requirements, generates the app icon, freezes the Django API, installs frontend packages from `package-lock.json`, and builds the installer. It does not terminate processes by executable name or run recursive cleanup commands. The installer is written to `frontend\release\लिपिAI Setup 1.0.0.exe`.

## API

| Endpoint | Purpose |
| --- | --- |
| `GET /api/health/` | Desktop startup health check |
| `GET /api/transliterate/?text=namaste` | Roman sound-based transliteration and suggestions |
| `GET /api/translate/?text=good%20morning` | Local dictionary translation and unknown-word report |
| `POST /api/import-excel/` | Import the first `.xlsx` worksheet |
| `POST /api/export-excel/` | Export edited cells to `.xlsx` |
| `POST /api/import-word/` | Import a bounded `.docx` document |
| `POST /api/export-word-doc/` | Export Word editor HTML to `.docx` |

The language data schema and contribution guidance are documented in [`backend/api/data/README.md`](backend/api/data/README.md).
