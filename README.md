# my-editor

A personal video and photo editor that runs only on your own computer.

**Using it:** double-click `start.bat` (Windows) or run `./start.sh` (Mac/Linux). Everything else is in `Handbook.html`.

## For whoever works on the code

- `backend/`: Python and FastAPI. `projects.py` owns the project file format and safe saving. `server.py` listens on 127.0.0.1 only.
- `frontend/`: React and TypeScript. Every feature is a named action in `src/actions.ts`. All project changes go through `edit()` in `src/store.ts`, which gives undo and autosave.
- Time is always counted in whole project frames (30 each second), never in seconds. `src/timeline.ts` holds the editing rules as plain functions.
- `src/player/` plays the preview: small VP8 copies decoded by frame number, with the sound card as the clock. `backend/export.py` draws the same picture from the originals. `place()` exists in both and must stay the same.
- `backend/media.py` reads files and makes the preview copies. `backend/jobs.py` runs imports and exports in the background.
- Sound: `frontend/src/mix.ts` and `backend/mix.py` work out loudness over time and must stay the same (`tests/e2e/random.spec.ts` compares them). Changed speeds and even levels are made by `make_version` in `backend/media.py`, for the preview and the export alike. `frontend/src/recorder.ts` records the microphone.
- `tests/`: Playwright and axe-core tests that drive the real editor.
- To change the project format, raise `FORMAT_VERSION` and add a step to `UPGRADES` in `projects.py`.

Run the tests after starting the editor once:

    .venv/bin/python -m pip install -r backend/requirements-dev.txt    (Windows: .venv\Scripts\python)
    .venv/bin/python -m pytest backend
    cd tests && npm ci && npx playwright install chromium && npm test
