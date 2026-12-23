# my-editor

A personal video and photo editor that runs only on your own computer.

**Using it:** double-click `start.bat` (Windows) or run `./start.sh` (Mac/Linux). Everything else is in `Handbook.html`.

## For whoever works on the code

- `backend/`: Python and FastAPI. `projects.py` owns the project file format and safe saving. `server.py` listens on 127.0.0.1 only.
- `frontend/`: React and TypeScript. Every feature is a named action in `src/actions.ts`. All project changes go through `edit()` in `src/store.ts`, which gives undo and autosave.
- `tests/`: Playwright and axe-core tests that drive the real editor.
- To change the project format, raise `FORMAT_VERSION` and add a step to `UPGRADES` in `projects.py`.

Run the tests after starting the editor once:

    .venv/bin/python -m pip install -r backend/requirements-dev.txt    (Windows: .venv\Scripts\python)
    .venv/bin/python -m pytest backend
    cd tests && npm ci && npx playwright install chromium && npm test
