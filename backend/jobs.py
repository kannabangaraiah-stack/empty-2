"""Long work that runs in the background, so the editor never freezes: imports and exports."""

import json
import logging
import shutil
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Callable
from uuid import uuid4

from .export import Clock, Export
from .locations import media_reference
from .media import has_changed, inspect, prepare, stamp
from .projects import Json, ProjectError, patiently, place_new
from .tools import Cancelled, Work

log = logging.getLogger("my-editor")


class Job:
    def __init__(self, kind: str, folder: str, name: str):
        self.id, self.kind, self.folder, self.name = uuid4().hex, kind, folder, name
        self.state = "waiting"  # waiting, working, done, failed or cancelled
        self.progress = 0.0
        self.message = ""
        self.result: Json = {}
        self.work = Work()
        self.clock: Clock | None = None
        self.target: Path | None = None
        self.media_id: str | None = None  # For an import that remakes the copies of a known file.

    def report(self) -> Json:
        left = self.clock.left(self.progress) if self.clock and self.state == "working" else None
        return {
            "id": self.id, "kind": self.kind, "folder": self.folder, "name": self.name, "state": self.state,
            "progress": round(self.progress, 4), "secondsLeft": left, "message": self.message, "result": self.result,
        }


class Jobs:
    """One import and one export at a time, to stay gentle on an 8 GB laptop."""

    def __init__(self) -> None:
        self._jobs: dict[str, Job] = {}
        self._lock = threading.Lock()
        self._workers = {kind: ThreadPoolExecutor(1, thread_name_prefix=kind) for kind in ("import", "export")}

    def get(self, job_id: str) -> Job:
        job = self._jobs.get(job_id)
        if not job:
            raise ProjectError("That task is no longer running.", 404)
        return job

    def list(self, folder: str) -> list[Json]:
        with self._lock:
            return [job.report() for job in self._jobs.values() if job.folder == folder]

    def forget(self, job_id: str) -> None:
        """Cancels the job if it is still going, and removes it from the list."""
        with self._lock:
            job = self._jobs.pop(job_id, None)
        if job:
            job.work.cancel()

    def cancel(self, job_id: str) -> None:
        job = self.get(job_id)
        job.work.cancel()
        if job.state == "waiting":  # Nothing to stop, so there is no need to wait for its turn.
            job.state = "cancelled"

    def stop(self) -> None:
        """The editor is closing: end all work now, so that nothing keeps running unseen."""
        for job in list(self._jobs.values()):
            job.work.cancel()
        for worker in self._workers.values():
            worker.shutdown(cancel_futures=True)

    def tidy(self, folder: str, project_dir: Path, used: set[str]) -> None:
        """Clears half-made files that a crash left behind, and preview copies the project no longer uses."""
        if any(job["state"] in ("waiting", "working") for job in self.list(folder)):
            return
        cache = project_dir / "cache"
        for leftover in [*cache.glob("*.tmp"), *cache.glob("export-*")]:
            if leftover.is_dir() and not leftover.is_symlink():
                shutil.rmtree(leftover, ignore_errors=True)
        # Recent ones stay: another window may be busy with them, or an undo may still need them.
        old = time.time() - 24 * 3600
        for unfinished in [*(project_dir / "exports").glob("my-editor-*.part"), *(project_dir / "media").glob("my-editor-*.part")]:
            if unfinished.stat().st_mtime < old:
                unfinished.unlink(missing_ok=True)
        for copy in cache.glob("*/source.json"):  # Only folders that this app made have this file.
            if copy.parent.name not in used and copy.stat().st_mtime < old:
                shutil.rmtree(copy.parent, ignore_errors=True)

    def _add(self, job: Job, action: Callable[[Job], None]) -> Json:
        def run() -> None:
            try:
                job.work.check()
                job.clock, job.state = Clock(), "working"
                action(job)
                job.progress, job.state = 1.0, "done"
            except Cancelled:
                job.state = "cancelled"
            except ProjectError as error:
                job.message, job.state = str(error), "failed"
            except OSError as error:
                log.error("%s failed: %s", job.kind, error)
                full = getattr(error, "errno", None) == 28
                job.message = "The disk is full. Free some space and try again." if full else "A file could not be read or written. Close other programs that use it and try again."
                job.state = "failed"
            except Exception:
                log.exception("%s failed", job.kind)
                job.message, job.state = "Something unexpected went wrong. The black window has details.", "failed"

        with self._lock:
            self._jobs[job.id] = job
        self._workers[job.kind].submit(run)
        return job.report()

    def import_file(self, folder: str, project_dir: Path, path: Path, name: str, media_id: str | None = None) -> Json:
        """With a media_id, remakes the preview copies of a file the project already has."""
        if media_id:
            for job in list(self._jobs.values()):
                if (job.folder, job.media_id) == (folder, media_id) and job.state in ("waiting", "working"):
                    return job.report()  # Already being done, for example from before a page refresh.

        def action(job: Job) -> None:
            info = inspect(path)
            identity = media_id or uuid4().hex[:12]
            final = project_dir / "cache" / identity
            building = project_dir / "cache" / f"{identity}.{job.id[:6]}.tmp"

            def progress(value: float) -> None:
                job.progress = value

            try:
                facts = prepare(path, info, building, job.work, progress)
                job.work.check()
                (building / "source.json").write_text(json.dumps(stamp(path)))
                if final.exists():
                    patiently(lambda: shutil.rmtree(final))
                patiently(lambda: building.rename(final))
            finally:
                shutil.rmtree(building, ignore_errors=True)
            job.result = {"id": identity, "name": name, **media_reference(project_dir, path), **facts}

        job = Job("import", folder, name)
        job.media_id = media_id
        return self._add(job, action)

    def export(self, folder: str, project: Json, project_dir: Path, target_folder: Path, file_name: str) -> Json:
        def action(job: Job) -> None:
            target_folder.mkdir(parents=True, exist_ok=True)
            unfinished = target_folder / f"my-editor-{job.id}.part"

            def progress(value: float) -> None:
                job.progress = min(0.999, value)

            Export(project, project_dir, unfinished, project_dir / "cache" / f"export-{job.id[:8]}", job.work, progress).run()
            target = place_new(unfinished, target_folder, file_name, ".mp4")
            job.target = target
            job.result = {"file": str(target), "name": target.name, "bytes": target.stat().st_size}

        return self._add(Job("export", folder, file_name), action)


def media_state(project: Json, project_dir: Path) -> list[Json]:
    """For each file in the project: is the original still there, and are its preview copies ready?"""
    needed: dict[str, list[str]] = {
        "video": ["video.ivf", "video.json", "thumb.webp"], "audio": ["audio.pcm", "peaks.bin"], "image": ["image.webp", "thumb.webp"],
    }
    states: list[Json] = []
    for media in project["media"]:
        files = needed[media["kind"]] + (needed["audio"] if media["kind"] == "video" and media["audioFrames"] else [])
        cache = project_dir / "cache" / media["id"]
        states.append({
            "id": media["id"],
            "original": (project_dir / media["path"]).is_file(),
            "ready": all((cache / name).is_file() for name in files) and not has_changed(project_dir, media),
        })
    return states


