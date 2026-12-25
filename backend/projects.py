"""Creating, listing, opening and saving projects.

A project is a folder. `project.json` inside it holds the editing instructions.
Nothing in this file ever opens, changes or deletes a media file.
"""

import json
import os
import re
import shutil
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated, Any, Callable, Literal
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from .locations import is_absolute_anywhere

FORMAT_VERSION = 3
PROJECT_FILE = "project.json"
BACKUP_FILE = "project.backup.json"
DAMAGED_FILE = "project.damaged.json"
SUBFOLDERS = ("exports", "cache", "media")
MAX_NAME = 80

# When the format changes, add {old_version: function that returns the next version's data}.
UPGRADES: dict[int, Callable[[dict[str, Any]], dict[str, Any]]] = {}


def upgrade(from_version: int):
    def register(step):
        UPGRADES[from_version] = step
        return step

    return register


@upgrade(1)
def add_track_controls_and_markers(data: dict[str, Any]) -> dict[str, Any]:
    """Round 0 projects had empty tracks without controls."""
    tracks = [{**TRACK_CONTROLS, **track} for track in data.get("tracks", [])]
    return {**data, "formatVersion": 2, "tracks": tracks, "markers": data.get("markers", [])}


@upgrade(2)
def add_sound_tools(data: dict[str, Any]) -> dict[str, Any]:
    """Round 1 projects had no speed, fades or ducking. The new fields below start at values that change nothing."""
    return {**data, "formatVersion": 3}


TRACK_CONTROLS = {"muted": False, "solo": False, "hidden": False, "locked": False, "volume": 1.0, "duck": False, "duckAmount": 0.7}

Json = dict[str, Any]


class ProjectError(Exception):
    """A problem to show to the user in plain words."""

    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


class SaveConflict(ProjectError):
    def __init__(self) -> None:
        super().__init__("This project was changed in another window.", 409)


class _Part(BaseModel):
    # "allow" keeps fields this version does not know, instead of quietly deleting them on save.
    model_config = ConfigDict(extra="allow")


class Canvas(_Part):
    width: int = Field(1080, gt=0, le=8192)
    height: int = Field(1920, gt=0, le=8192)
    frameRate: int = Field(30, gt=0, le=240)


Id = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")]
Volume = Annotated[float, Field(ge=0, le=2)]
Frames = Annotated[int, Field(ge=0, le=30 * 60 * 60 * 24)]


class Media(_Part):
    """A file the user brought in. The lengths are in project frames, counted while making the preview copy."""

    id: Id
    name: str
    kind: Literal["video", "audio", "image"]
    width: int = Field(0, ge=0)
    height: int = Field(0, ge=0)
    frames: Frames = 0
    audioFrames: Frames = 0
    alpha: bool = False
    path: str = Field(min_length=1)
    pathKind: Literal["relative", "absolute"]

    @model_validator(mode="after")
    def path_matches_its_kind(self) -> "Media":
        if (self.pathKind == "absolute") != is_absolute_anywhere(self.path):
            raise ValueError("media path does not match its pathKind")
        return self


class VolumePoint(_Part):
    """`at` counts from the start of the file at the clip's speed, like the clip's `in`. So trimming moves no points."""

    at: Frames
    volume: Volume


class Evened(_Part):
    """What FFmpeg measured in the whole file, and the loudness to bring it to. The sound itself is never stored."""

    target: float = Field(ge=-70, le=-5)
    peak: float = Field(ge=-9, le=0)
    range: float = Field(ge=1, le=50)
    measured: float = Field(ge=-99, le=0)
    measuredPeak: float = Field(ge=-99, le=99)
    measuredRange: float = Field(ge=0, le=99)
    measuredThreshold: float = Field(ge=-99, le=0)
    offset: float = Field(ge=-99, le=99)


class Clip(_Part):
    """A piece of a file on a track. All positions are whole project frames, so nothing can drift."""

    id: Id
    mediaId: Id
    start: Frames
    length: int = Field(ge=1, le=30 * 60 * 60 * 24)
    in_: Frames = Field(0, alias="in")  # Where in the file the clip begins.
    volume: Volume = 1.0
    muted: bool = False
    fit: Literal["fit", "fill", "blur"] = "blur"
    # A clip's length, `in`, points and fades all count frames as they are heard, so after the speed change.
    speed: float = Field(1.0, ge=0.25, le=4)
    fadeIn: Frames = 0
    fadeOut: Frames = 0
    crossfade: Frames = 0  # With the clip just before this one, if they touch.
    points: list[VolumePoint] = Field([], max_length=2000)
    even: Evened | None = None
    link: Id | None = None  # A video and its own sound share a link and move together.

    @model_validator(mode="after")
    def points_are_in_order(self) -> "Clip":
        if any(a.at >= b.at for a, b in zip(self.points, self.points[1:])):
            raise ValueError("volume points are out of order")
        return self


class Track(_Part):
    id: Id
    kind: Literal["captions", "video", "voice", "audio"]
    name: str
    clips: list[Clip] = []
    muted: bool = False
    solo: bool = False
    hidden: bool = False
    locked: bool = False
    volume: Volume = 1.0
    duck: bool = False  # For Audio tracks: go down while a Voice track is heard.
    duckAmount: float = Field(0.7, ge=0, le=1)


class Marker(_Part):
    id: Id
    frame: Frames
    note: str = Field("", max_length=500)


class Project(_Part):
    app: Literal["my-editor"] = "my-editor"
    formatVersion: Literal[3] = FORMAT_VERSION
    id: str
    name: str = Field(min_length=1, max_length=MAX_NAME)
    createdAt: str
    savedAt: str
    revision: int = Field(ge=1)
    savedBy: str = ""  # The browser window that saved last. Lets it repeat a save whose reply got lost.
    canvas: Canvas = Field(default_factory=Canvas)
    media: list[Media] = []
    tracks: list[Track]
    markers: list[Marker] = []

    @model_validator(mode="after")
    def clips_fit_together(self) -> "Project":
        media = {m.id: m for m in self.media}
        if len(media) != len(self.media):
            raise ValueError("two media files share an id")
        for track in self.tracks:
            end = 0
            for clip in sorted(track.clips, key=lambda c: c.start):
                if clip.mediaId not in media:
                    raise ValueError("a clip uses a file that is not in the project")
                if clip.start < end:
                    raise ValueError("two clips overlap on one track")
                end = clip.start + clip.length
        return self


def default_tracks() -> list[Json]:
    tracks = [{"id": "captions", "kind": "captions", "name": "Captions", "clips": [], **TRACK_CONTROLS}]
    for kind in ("video", "voice", "audio"):
        for n in (1, 2, 3):
            tracks.append({"id": f"{kind}-{n}", "kind": kind, "name": f"{kind.title()} {n}", "clips": [], **TRACK_CONTROLS})
    return tracks


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def clean_name(name: str) -> str:
    name = " ".join(name.split())
    if not name:
        raise ProjectError("Please type a name for the project.")
    if len(name) > MAX_NAME:
        raise ProjectError(f"Please use a name of {MAX_NAME} characters or fewer.")
    return name


def folder_name_for(name: str) -> str:
    """Turn a project name into a folder name that Windows, Mac and Linux all accept."""
    folder = re.sub(r'[<>:"/\\|?*\x00-\x1f]', " ", name)
    folder = " ".join(folder.split())[:60].strip(" .")
    if re.fullmatch(r"(con|prn|aux|nul|com\d|lpt\d)(\..*)?", folder, re.IGNORECASE):
        folder = f"{folder} project" if "." not in folder else f"Project {folder}"
    return folder or "Project"


def check_and_upgrade(data: Any) -> Json:
    if not isinstance(data, dict) or not isinstance(data.get("formatVersion"), int):
        raise ProjectError("This is not a my-editor project file.", 422)
    if data["formatVersion"] > FORMAT_VERSION:
        raise ProjectError("This project was made by a newer version of my-editor. Update my-editor to open it.", 422)
    while data["formatVersion"] < FORMAT_VERSION:
        upgrade = UPGRADES.get(data["formatVersion"])
        if upgrade is None:
            raise ProjectError("This project's format is too old to open.", 422)
        data = upgrade(data)
    try:
        return Project.model_validate(data).model_dump(by_alias=True)
    except ValidationError as error:
        raise ProjectError("The project file is damaged or incomplete.", 422) from error


def patiently(action: Callable[[], Any]) -> None:
    """Windows: a virus scanner may hold a new file for a moment, so try again a few times."""
    for attempt in range(7):
        try:
            action()
            return
        except PermissionError:
            if attempt == 6:
                raise
            time.sleep(0.05 * 2**attempt)


def place_new(finished: Path, folder: Path, stem: str, suffix: str) -> Path:
    """Gives a finished file its real name. If that name is taken, adds a number. Never replaces anything."""
    for n in range(1, 10_000):
        target = folder / (f"{stem}{suffix}" if n == 1 else f"{stem} ({n}){suffix}")
        if target.exists():
            continue
        try:
            patiently(lambda: finished.rename(target))
            return target
        except FileExistsError:  # Someone else took the name just now.
            continue
    raise ProjectError("There are too many files with this name in the folder.")


def write_safely(target: Path, data: bytes) -> None:
    """Write a complete new file first, then swap it in. A crash leaves the old or new file, never half of one."""
    temporary = target.with_name(f"{target.name}.{uuid4().hex}.tmp")
    try:
        with open(temporary, "xb") as file:
            file.write(data)
            file.flush()
            os.fsync(file.fileno())
        patiently(lambda: os.replace(temporary, target))
    finally:
        temporary.unlink(missing_ok=True)


def read_file(path: Path) -> Json:
    try:
        data = json.loads(path.read_bytes())
    except (ValueError, RecursionError) as error:
        raise ProjectError("The project file is damaged and cannot be read.", 422) from error
    return check_and_upgrade(data)


class ProjectStore:
    def __init__(self, root: Path):
        self.root = root
        self._lock = threading.Lock()

    def path(self, folder: str) -> Path:
        """Only ever a real folder directly inside the projects folder."""
        path = self.root / folder
        if not folder or folder in (".", "..") or re.search(r"[/\\:\x00]", folder) or path.is_symlink():
            raise ProjectError("That is not a valid project folder.", 404)
        if not (path / PROJECT_FILE).is_file() and not (path / BACKUP_FILE).is_file():
            raise ProjectError("That project could not be found. It may have been moved or renamed.", 404)
        return path

    def _load(self, path: Path) -> tuple[Json, bool]:
        """Returns the project, and whether the safety copy had to be used."""
        try:
            return read_file(path / PROJECT_FILE), False
        except (ProjectError, FileNotFoundError) as problem:
            if "newer version" in str(problem):
                raise
            try:
                return read_file(path / BACKUP_FILE), True
            except (ProjectError, FileNotFoundError):
                raise problem from None

    def list(self) -> list[Json]:
        if not self.root.is_dir():
            return []
        found = []
        for path in self.root.iterdir():
            try:
                self.path(path.name)
            except ProjectError:
                continue
            try:
                project, _ = self._load(path)
                found.append({"folder": path.name, "name": project["name"], "savedAt": project["savedAt"], "problem": None})
            except (ProjectError, OSError) as error:
                problem = str(error) if isinstance(error, ProjectError) else "This project cannot be read right now."
                found.append({"folder": path.name, "name": path.name, "savedAt": "", "problem": problem})
        return sorted(found, key=lambda item: item["savedAt"], reverse=True)

    def create(self, name: str, allow_same_name: bool = False) -> Json:
        name = clean_name(name)
        if not allow_same_name and any(p["name"].casefold() == name.casefold() for p in self.list()):
            raise ProjectError(f"You already have a project called {name}. Please choose another name.")
        base = folder_name_for(name)
        self.root.mkdir(parents=True, exist_ok=True)
        for n in range(1, 1000):
            folder = base if n == 1 else f"{base} ({n})"
            try:
                (self.root / folder).mkdir()  # Fails if it exists, so nothing is ever overwritten.
                break
            except FileExistsError:
                continue
        else:
            raise ProjectError("There are too many projects with this name. Please choose another.")
        path = self.root / folder
        time_now = now()
        project = Project(
            id=str(uuid4()), name=name, createdAt=time_now, savedAt=time_now, revision=1,
            tracks=[Track(**track) for track in default_tracks()],
        ).model_dump(by_alias=True)
        try:
            for sub in SUBFOLDERS:
                (path / sub).mkdir()
            self._write(path, project)
        except OSError:
            shutil.rmtree(path, ignore_errors=True)  # Only the folder made a moment ago, never an older one.
            raise
        return {"folder": folder, "project": project, "usedBackup": False}

    def open(self, folder: str) -> Json:
        with self._lock:
            path = self.path(folder)
            for leftover in path.glob("project*.json.*.tmp"):  # Unfinished writes from a crash.
                leftover.unlink(missing_ok=True)
            project, used_backup = self._load(path)
        return {"folder": folder, "project": project, "usedBackup": used_backup}

    def save(self, folder: str, incoming: Any, base_revision: int, window: str, overwrite: bool) -> Json:
        incoming = check_and_upgrade(incoming)
        clean_name(incoming["name"])
        with self._lock:
            path = self.path(folder)
            current, used_backup = self._load(path)
            if incoming["id"] != current["id"]:
                raise ProjectError("The folder now holds a different project, so nothing was saved.", 409)
            for field in ("createdAt", "savedAt", "revision", "savedBy"):  # The server decides these.
                incoming[field] = current[field]
            if incoming == current and not used_backup:
                return {"revision": current["revision"], "savedAt": current["savedAt"]}
            own_repeat = current["savedBy"] == window
            if base_revision != current["revision"] and not own_repeat and not overwrite:
                raise SaveConflict()
            incoming.update(revision=current["revision"] + 1, savedAt=now(), savedBy=window)
            main = path / PROJECT_FILE
            if used_backup:
                if main.is_file():
                    shutil.copyfile(main, path / DAMAGED_FILE)
            else:
                write_safely(path / BACKUP_FILE, main.read_bytes())
            self._write(path, incoming)
            return {"revision": incoming["revision"], "savedAt": incoming["savedAt"]}

    @staticmethod
    def _write(path: Path, project: Json) -> None:
        write_safely(path / PROJECT_FILE, json.dumps(project, indent=2, ensure_ascii=False).encode("utf-8"))
