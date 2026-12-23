"""The small local server: shows the editor and saves projects. It answers this computer only."""

import argparse
import logging
import mimetypes
import shutil
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import uvicorn
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .locations import projects_folder
from .projects import ProjectError, ProjectStore

HOST = "127.0.0.1"  # This computer only. Never change this to 0.0.0.0.
APP_FOLDER = Path(__file__).resolve().parent.parent
log = logging.getLogger("my-editor")

# Some Windows computers label .js files as plain text, which makes browsers refuse to run them.
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/css", ".css")


class NewProject(BaseModel):
    name: str
    allowSameName: bool = False


class SaveProject(BaseModel):
    project: dict[str, Any]
    baseRevision: int
    window: str
    overwrite: bool = False


def refusal(request: Request) -> str | None:
    """Other websites open in the same browser must not be able to talk to the editor."""
    host = request.headers.get("host", "")
    try:
        name = urlsplit(f"//{host}").hostname
    except ValueError:
        name = None
    if name not in ("127.0.0.1", "localhost"):
        return "This server only answers on this computer."
    origin = request.headers.get("origin")
    if origin is not None and origin != f"http://{host}":
        return "Requests from other websites are not allowed."
    return None


def create_app(root: Path) -> FastAPI:
    # The automatic API pages are off: they would load files from the internet.
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    store = ProjectStore(root)

    @app.middleware("http")
    async def protect(request: Request, call_next):
        problem = refusal(request)
        response = JSONResponse({"message": problem}, 403) if problem else await call_next(request)
        response.headers["Cache-Control"] = "no-cache"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
            "media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
        )
        return response

    @app.exception_handler(ProjectError)
    async def project_problem(_: Request, error: ProjectError):
        return JSONResponse({"message": str(error)}, error.status)

    @app.exception_handler(RequestValidationError)
    async def bad_request(_: Request, error: RequestValidationError):
        return JSONResponse({"message": "The editor sent something the server did not understand."}, 422)

    @app.exception_handler(OSError)
    async def disk_problem(_: Request, error: OSError):
        log.error("Disk problem: %s", error)
        return JSONResponse(
            {"message": "The project folder could not be read or written. Check that the disk is not full."}, 500
        )

    @app.get("/api/health")
    def health():
        return {
            "app": "my-editor",
            "projectsFolder": str(root),
            "ffmpeg": bool(shutil.which("ffmpeg") and shutil.which("ffprobe")),
        }

    @app.get("/api/projects")
    def list_projects():
        return store.list()

    @app.post("/api/projects", status_code=201)
    def create_project(body: NewProject):
        return store.create(body.name, body.allowSameName)

    @app.get("/api/projects/{folder}")
    def open_project(folder: str):
        return store.open(folder)

    @app.put("/api/projects/{folder}")
    def save_project(folder: str, body: SaveProject):
        return store.save(folder, body.project, body.baseRevision, body.window, body.overwrite)

    @app.get("/handbook")
    def handbook():
        return FileResponse(APP_FOLDER / "Handbook.html")

    screen = APP_FOLDER / "frontend" / "dist"
    if screen.is_dir():
        app.mount("/", StaticFiles(directory=screen, html=True))
    return app


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8765)
    port = parser.parse_args().port
    uvicorn.run(create_app(projects_folder()), host=HOST, port=port, log_level="warning")
