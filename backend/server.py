"""The small local server: shows the editor and saves projects. It answers this computer only."""

import argparse
import logging
import mimetypes
import re
import shutil
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlsplit
from uuid import uuid4

import uvicorn
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool
from starlette.requests import ClientDisconnect
from pydantic import BaseModel, ValidationError

from .computer import Settings, pick, show_in_folder
from .jobs import Jobs, media_state
from .locations import projects_folder
from .media import check_type
from .projects import Evened, ProjectError, ProjectStore, folder_name_for, place_new

HOST = "127.0.0.1"  # This computer only. Never change this to 0.0.0.0.
APP_FOLDER = Path(__file__).resolve().parent.parent
log = logging.getLogger("my-editor")

# Some Windows computers label .js files as plain text, which makes browsers refuse to run them.
mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("text/css", ".css")


PREVIEW_FILES = {
    "video.ivf": "application/octet-stream", "video.json": "application/json", "audio.pcm": "application/octet-stream",
    "peaks.bin": "application/octet-stream", "thumb.webp": "image/webp", "image.webp": "image/webp",
}


class NewProject(BaseModel):
    name: str
    allowSameName: bool = False


class SaveProject(BaseModel):
    project: dict[str, Any]
    baseRevision: int
    window: str
    overwrite: bool = False


class ImportFiles(BaseModel):
    paths: list[str]


class EvenOut(BaseModel):
    media: list[str]


class Pick(BaseModel):
    what: Literal["files", "folder"]
    title: str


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
    store, jobs, settings = ProjectStore(root), Jobs(), Settings(root)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        yield
        jobs.stop()

    # The automatic API pages are off: they would load files from the internet.
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)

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

    # ---- Files: bringing them in, and their preview copies ----

    @app.post("/api/pick")
    def pick_files(body: Pick):
        """Opens the computer's own file window. Only this way does the editor learn where an original is."""
        return pick(body.what, body.title)

    @app.post("/api/projects/{folder}/import")
    def import_files(folder: str, body: ImportFiles):
        path = store.path(folder)
        return [jobs.import_file(folder, path, Path(p), Path(p).name) for p in body.paths]

    @app.post("/api/projects/{folder}/upload")
    async def receive_dropped_file(folder: str, name: str, request: Request):
        """A browser never says where a dropped file came from, so the project keeps its own copy of it."""
        media = store.path(folder) / "media"
        media.mkdir(exist_ok=True)
        plain = Path(name.replace("\\", "/")).name
        stem, suffix = folder_name_for(Path(plain).stem), "".join(ch for ch in Path(plain).suffix if ch.isalnum() or ch == ".")
        check_type(Path(plain))  # Before copying anything.
        unfinished = media / f"my-editor-{uuid4().hex}.part"
        try:
            with open(unfinished, "xb") as file:
                async for piece in request.stream():
                    await run_in_threadpool(file.write, piece)
            target = place_new(unfinished, media, stem, suffix)
        except ClientDisconnect:
            raise ProjectError("The file did not arrive completely.") from None
        finally:
            unfinished.unlink(missing_ok=True)
        return jobs.import_file(folder, store.path(folder), target, plain)

    @app.get("/api/projects/{folder}/media")
    def list_media_state(folder: str):
        project = store.open(folder)["project"]
        jobs.tidy(folder, store.path(folder), project)
        return media_state(project, store.path(folder))

    @app.post("/api/projects/{folder}/media/{media_id}/prepare")
    def remake_previews(folder: str, media_id: str):
        """Remakes lost preview copies."""
        media = next((m for m in store.open(folder)["project"]["media"] if m["id"] == media_id), None)
        if not media:
            raise ProjectError("That file is not in this project.", 404)
        path = store.path(folder)
        return jobs.import_file(folder, path, (path / media["path"]).resolve(), media["name"], media_id)

    @app.get("/api/projects/{folder}/preview/{media_id}/{name}")
    def preview_file(folder: str, media_id: str, name: str):
        if name not in PREVIEW_FILES or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", media_id):
            raise ProjectError("There is no such preview copy.", 404)
        file = store.path(folder) / "cache" / media_id / name
        if not file.is_file():
            raise ProjectError("The preview copy is missing.", 404)
        return FileResponse(file, media_type=PREVIEW_FILES[name])

    @app.get("/api/projects/{folder}/sound/{media_id}")
    def changed_sound(folder: str, media_id: str, speed: float = 1, even: str = ""):
        """A faster, slower or evened-out version of a sound, for the preview."""
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", media_id) or not 0.25 <= speed <= 4:
            raise ProjectError("There is no such sound.", 404)
        try:
            wanted = Evened.model_validate_json(even).model_dump() if even else None
        except ValidationError:
            raise ProjectError("There is no such sound.", 404) from None
        return FileResponse(jobs.version(store.path(folder) / "cache" / media_id, speed, wanted), media_type="application/octet-stream")

    @app.post("/api/projects/{folder}/even")
    def even_out(folder: str, body: EvenOut):
        media = [m for m in store.open(folder)["project"]["media"] if m["id"] in body.media and m["audioFrames"]]
        if not media:
            raise ProjectError("That sound is not in this project.", 404)
        return jobs.even_out(folder, store.path(folder), media)

    # ---- Background tasks ----

    @app.get("/api/projects/{folder}/jobs")
    def list_jobs(folder: str):
        return jobs.list(folder)

    @app.delete("/api/jobs/{job_id}")
    def forget_job(job_id: str):
        jobs.forget(job_id)

    @app.post("/api/jobs/{job_id}/cancel")
    def cancel_job(job_id: str):
        jobs.cancel(job_id)

    @app.post("/api/projects/{folder}/export")
    def export_project(folder: str):
        """Exports the project as it was last saved."""
        project = store.open(folder)["project"]
        chosen = settings.read()["exportFolder"]
        target = Path(chosen) if chosen else store.path(folder) / "exports"
        return jobs.export(folder, project, store.path(folder), target, folder_name_for(project["name"]))

    @app.post("/api/jobs/{job_id}/show")
    def show_export(job_id: str):
        target = jobs.get(job_id).target
        if not target:
            raise ProjectError("The export is not finished.")
        show_in_folder(target)

    @app.get("/api/settings")
    def read_settings():
        return settings.read()

    @app.put("/api/settings")
    def write_settings(body: dict[str, Any]):
        return settings.write(body)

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
    uvicorn.run(create_app(projects_folder()), host=HOST, port=port, log_level="warning", timeout_graceful_shutdown=2)
