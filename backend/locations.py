"""Where things live on this computer, and how a project remembers where a media file is."""

import os
import sys
from pathlib import Path, PurePosixPath, PureWindowsPath

FOLDER_NAME = "My Editor Projects"


def documents_folder() -> Path:
    if sys.platform == "win32":
        # Ask Windows, because the Documents folder can be moved (for example into OneDrive).
        import ctypes

        CSIDL_PERSONAL, MAX_PATH = 5, 260
        buffer = ctypes.create_unicode_buffer(MAX_PATH)
        if ctypes.windll.shell32.SHGetFolderPathW(None, CSIDL_PERSONAL, None, 0, buffer) == 0 and buffer.value:
            return Path(buffer.value)
    return Path.home() / "Documents"


def is_in_onedrive(folder: Path) -> bool:
    return any(part.lower().startswith("onedrive") for part in folder.parts)


def projects_folder() -> Path:
    """Documents/My Editor Projects, or the user's own folder if OneDrive would upload Documents."""
    override = os.environ.get("MY_EDITOR_PROJECTS")
    if override:
        return Path(override)
    in_home = Path.home() / FOLDER_NAME
    in_documents = documents_folder() / FOLDER_NAME
    # Existing projects win, so nobody's work seems to vanish if OneDrive is switched on or off.
    for folder in (in_home, in_documents):
        if folder.is_dir():
            return folder
    return in_home if is_in_onedrive(in_documents) else in_documents


def media_reference(project_dir: Path, media_file: Path) -> dict[str, str]:
    """How the project file remembers a media file: relative, unless it is on another drive."""
    try:
        relative = os.path.relpath(media_file, project_dir)
    except ValueError:  # Windows: C: and D: have no relative path between them.
        return {"path": media_file.as_posix(), "pathKind": "absolute"}
    return {"path": Path(relative).as_posix(), "pathKind": "relative"}


def is_absolute_anywhere(path: str) -> bool:
    return PurePosixPath(path).is_absolute() or bool(PureWindowsPath(path).drive or PureWindowsPath(path).root)
