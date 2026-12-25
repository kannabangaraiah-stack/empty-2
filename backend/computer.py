"""Things only the computer itself can do: file pickers, opening a folder, and remembering settings."""

import json
import os
import subprocess
import sys
from pathlib import Path

from .media import AUDIO_TYPES, IMAGE_TYPES, VIDEO_TYPES
from .projects import Json, ProjectError, write_safely

# Runs in a separate short-lived Python, because window code must not share the server's process.
PICKER = """
import json, sys, tkinter
from tkinter import filedialog
if sys.platform == "win32":
    import ctypes
    try: ctypes.windll.shcore.SetProcessDpiAwareness(1)
    except (AttributeError, OSError): pass
what, title, types = json.loads(sys.argv[1])
root = tkinter.Tk(); root.withdraw(); root.attributes("-topmost", True); root.update()
if what == "folder": found = [filedialog.askdirectory(parent=root, title=title, mustexist=True)]
else: found = filedialog.askopenfilenames(parent=root, title=title, filetypes=[("Videos, sounds and photos", types), ("All files", "*")])
sys.stdout.buffer.write(json.dumps([f for f in found if f]).encode("utf-8"))
"""


def pick(what: str, title: str) -> list[str]:
    types = " ".join(f"*{t}" for t in sorted(VIDEO_TYPES | AUDIO_TYPES | IMAGE_TYPES))
    options = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}
    result = subprocess.run([sys.executable, "-c", PICKER, json.dumps([what, title, types])], capture_output=True, **options)
    if result.returncode != 0:
        raise ProjectError("The file window could not open on this computer. Drag the files into the Library instead.", 501)
    return json.loads(result.stdout or b"[]")


def show_in_folder(file: Path) -> None:
    if not file.exists():
        raise ProjectError("The exported file is no longer there.", 404)
    if os.name == "nt":
        subprocess.Popen(f'explorer /select,"{file}"')  # Explorer needs exactly this form.
    else:
        try:
            subprocess.Popen(["open", "-R", file] if sys.platform == "darwin" else ["xdg-open", file.parent], stderr=subprocess.DEVNULL)
        except FileNotFoundError:
            raise ProjectError(f"The folder could not be opened. The file is at {file}", 501) from None


DEFAULTS: Json = {"uiSize": 100, "reduceMotion": False, "exportFolder": ""}


class Settings:
    """Kept beside the projects, for the whole app."""

    def __init__(self, root: Path):
        self.file = root / "settings.json"

    def read(self) -> Json:
        try:
            saved = json.loads(self.file.read_text("utf-8"))
        except (OSError, ValueError):
            saved = {}
        return self._check({**DEFAULTS, **(saved if isinstance(saved, dict) else {})})

    def write(self, changes: Json) -> Json:
        settings = self._check({**self.read(), **changes})
        self.file.parent.mkdir(parents=True, exist_ok=True)
        write_safely(self.file, json.dumps(settings, indent=2, ensure_ascii=False).encode("utf-8"))
        return settings

    @staticmethod
    def _check(settings: Json) -> Json:
        size, folder = settings["uiSize"], settings["exportFolder"]
        return {
            "uiSize": min(150, max(90, size)) if type(size) is int else 100,
            "reduceMotion": settings["reduceMotion"] is True,
            "exportFolder": folder if isinstance(folder, str) and folder and Path(folder).is_absolute() else "",
        }
