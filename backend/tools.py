"""Running FFmpeg: finding it, watching its progress, cancelling it, and explaining its errors."""

import json
import os
import shutil
import subprocess
import threading
from pathlib import Path
from typing import Callable

from .projects import ProjectError

NO_FFMPEG = "FFmpeg, the free video tool, was not found. The Handbook shows how to install it. Then start my-editor again."


class Cancelled(Exception):
    pass


class Work:
    """One long piece of work. Cancelling it stops any program it started."""

    def __init__(self) -> None:
        self.cancelled = False
        self._running: set[subprocess.Popen] = set()
        self._lock = threading.Lock()

    def cancel(self) -> None:
        with self._lock:
            self.cancelled = True
            for process in self._running:
                process.kill()

    def check(self) -> None:
        if self.cancelled:
            raise Cancelled()

    def start(self, command: list, **options) -> subprocess.Popen:
        if os.name == "nt":  # No flashing black windows, and the rest of the laptop stays responsive.
            options["creationflags"] = subprocess.CREATE_NO_WINDOW | subprocess.BELOW_NORMAL_PRIORITY_CLASS
        with self._lock:
            self.check()
            process = subprocess.Popen([str(part) for part in command], **options)
            self._running.add(process)
        return process

    def finish(self, process: subprocess.Popen) -> int:
        code = process.wait()
        with self._lock:
            self._running.discard(process)
        self.check()
        return code


def program(name: str) -> str:
    found = shutil.which(name)
    if not found:
        raise ProjectError(NO_FFMPEG, 503)
    return found


def source(path: Path) -> list[str]:
    """FFmpeg input for a local file. "file:" stops odd file names being read as options or web addresses."""
    return ["-protocol_whitelist", "file,pipe", "-i", f"file:{path}"]


def explain(log: str) -> str:
    if "No space left" in log:
        return "The disk is full. Free some space and try again."
    if "moov atom not found" in log or "Invalid data found" in log:
        return "This file is damaged or incomplete, so it cannot be read."
    if "Permission denied" in log:
        return "Windows would not let my-editor read or write the file. Close other programs that use it and try again."
    lines = [line for line in log.strip().splitlines() if line.strip()]
    return f"FFmpeg could not finish. It said: {lines[-1][:200] if lines else 'nothing'}"


def run_ffmpeg(work: Work, arguments: list, log_file: Path, on_frame: Callable[[float], None] | None = None) -> str:
    """Runs FFmpeg to the end, and returns what it said. on_frame gets the seconds finished so far."""
    command = [program("ffmpeg"), "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-progress", "pipe:1", *arguments]
    with open(log_file, "w+", encoding="utf-8", errors="replace") as log:
        process = work.start(command, stdout=subprocess.PIPE, stderr=log, text=True)
        for line in process.stdout:
            name, _, value = line.partition("=")
            if on_frame and name == "out_time_us" and value.strip().lstrip("-").isdigit():
                on_frame(int(value) / 1_000_000)
        process.stdout.close()
        code = work.finish(process)
        log.seek(0)
        said = log.read()
        if code != 0:
            raise ProjectError(explain(said), 422)
        return said


def probe(path: Path) -> dict:
    command = [program("ffprobe"), "-v", "error", "-show_format", "-show_streams", "-of", "json", *source(path)]
    options = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}
    result = subprocess.run(command, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60, **options)
    if result.returncode != 0:
        raise ProjectError(explain(result.stderr), 422)
    return json.loads(result.stdout)
