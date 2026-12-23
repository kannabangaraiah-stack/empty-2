"""Starts my-editor: checks the tools it needs, prepares it, runs the local server and opens the browser.

Uses only what comes with Python, because it runs before anything else is installed.
"""

from __future__ import annotations  # Lets very old Pythons reach the "too old" message.

import hashlib
import http.client
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import time
import urllib.request
import webbrowser
from pathlib import Path

HERE = Path(__file__).resolve().parent
FRONTEND = HERE / "frontend"
VENV = HERE / ".venv"
VENV_PYTHON = VENV / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
STAMPS = HERE / ".venv" / "my-editor-prepared.json"
PORTS = range(8765, 8775)
STARTING_PORT = 8764  # Held while starting, so that two starts cannot trip over each other.

INSTALL = {  # tool: (Windows command, web page)
    "Python": ("winget install -e --id Python.Python.3.14", "https://www.python.org/downloads/"),
    "Node.js": ("winget install -e --id OpenJS.NodeJS.LTS", "https://nodejs.org/en/download"),
    "FFmpeg": ("winget install -e --id Gyan.FFmpeg", "https://ffmpeg.org/download.html"),
    "Git": ("winget install -e --id Git.Git", "https://git-scm.com/downloads"),
}


class CannotStart(Exception):
    pass


def how_to_install(tool: str) -> str:
    command, page = INSTALL[tool]
    if os.name == "nt":
        return (
            f"  How to install {tool}:\n"
            f'    1. Click the Windows Start button, type "Terminal" and press Enter.\n'
            f"    2. Paste this line and press Enter:  {command}\n"
            f"    3. When it finishes, close this window and double-click start.bat again.\n"
            f"    (Or download it from {page})\n"
        )
    return f"  Get {tool} from {page} and then start my-editor again.\n"


def node_is_new_enough(version: str) -> bool:
    match = re.match(r"v(\d+)\.(\d+)", version)
    if not match:
        return False
    major, minor = int(match[1]), int(match[2])
    return (major == 20 and minor >= 19) or (major == 22 and minor >= 12) or major > 22


def check_tools() -> None:
    print("Checking the tools my-editor needs...")
    missing = []
    if sys.version_info < (3, 11):
        missing.append(("Python", f"Python {sys.version.split()[0]} is too old. Version 3.11 or newer is needed."))
    else:
        print(f"  Python   OK ({sys.version.split()[0]})")

    node, npm = shutil.which("node"), shutil.which("npm")
    version = ""
    if node and npm:
        version = subprocess.run([node, "--version"], capture_output=True, text=True).stdout.strip()
    if not version:
        missing.append(("Node.js", "Node.js is not installed."))
    elif not node_is_new_enough(version):
        missing.append(("Node.js", f"Node.js {version} is too old. Version 22.12 or newer is needed."))
    else:
        print(f"  Node.js  OK ({version})")

    for tool, programs, need in (
        ("FFmpeg", ("ffmpeg", "ffprobe"), "You need it from Round 1, to work with videos."),
        ("Git", ("git",), "You need it to keep a history of the app's code."),
    ):
        if all(shutil.which(program) for program in programs):
            print(f"  {tool:<8} OK")
        else:
            print(f"\n  {tool} is NOT installed. my-editor can still start today.\n  {need}\n{how_to_install(tool)}")

    if missing:
        raise CannotStart("\n".join(f"{problem}\n{how_to_install(tool)}" for tool, problem in missing))


def fingerprint(paths: list[Path]) -> str:
    """Changes whenever any of these files change, so work is only repeated when needed."""
    digest = hashlib.sha256(sys.version.encode())
    for path in paths:
        for file in sorted(path.rglob("*")) if path.is_dir() else [path]:
            if file.is_file():
                digest.update(str(file.relative_to(HERE)).encode() + file.read_bytes())
    return digest.hexdigest()


def prepare() -> None:
    node, npm = shutil.which("node"), shutil.which("npm")
    requirements = HERE / "backend" / "requirements.txt"
    try:
        done = json.loads(STAMPS.read_text())
    except (OSError, ValueError):
        done = {}

    def step(name: str, message: str, mark: str, result: Path, commands: list[list], folder: Path) -> None:
        if done.get(name) == mark and result.exists():
            return
        print(message)
        for command in commands:
            if subprocess.run(command, cwd=folder).returncode != 0:
                raise CannotStart(
                    "That step did not work. The lines above say why.\n"
                    "The first start needs the internet, so check your connection and try again."
                )
        done[name] = mark
        STAMPS.write_text(json.dumps(done))

    step(
        "python", "\nGetting the Python parts (first time only, needs the internet)...", fingerprint([requirements]),
        VENV_PYTHON,
        [[sys.executable, "-m", "venv", "--clear", VENV],
         [VENV_PYTHON, "-m", "pip", "install", "--quiet", "--disable-pip-version-check", "-r", requirements]],
        HERE,
    )
    step(
        "packages", "\nGetting the screen parts (first time only, needs the internet)...",
        fingerprint([FRONTEND / "package-lock.json"]), FRONTEND / "node_modules" / ".package-lock.json",
        [[npm, "ci", "--no-audit", "--no-fund"]], FRONTEND,
    )
    sources = [FRONTEND / name for name in ("src", "index.html", "package-lock.json", "vite.config.ts", "tsconfig.json")]
    step(
        "screen", "\nPreparing the screen...", fingerprint(sources), FRONTEND / "dist" / "index.html",
        # Run directly instead of through npm, whose Windows helpers fail if the folder's path contains "&".
        [[node, "node_modules/typescript/bin/tsc", "--noEmit"], [node, "node_modules/vite/bin/vite.js", "build", "--logLevel", "warn"]],
        FRONTEND,
    )


def is_my_editor(port: int) -> bool:
    try:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(f"http://127.0.0.1:{port}/api/health", timeout=2) as reply:
            return json.load(reply).get("app") == "my-editor"
    except (OSError, ValueError, AttributeError, http.client.HTTPException):
        return False


def port_is_free(port: int) -> bool:
    with socket.socket() as test:
        if os.name != "nt":  # Allows a quick restart. On Windows this option means something else.
            test.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            test.bind(("127.0.0.1", port))
            return True
        except OSError:
            return False


def open_browser(address: str) -> None:
    """Chrome if it is installed, then Edge, then whatever the computer normally uses."""
    if os.name == "nt":
        roots = [os.environ.get(name) for name in ("PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA")]
        for program in (r"Google\Chrome\Application\chrome.exe", r"Microsoft\Edge\Application\msedge.exe"):
            for root in filter(None, roots):
                if (Path(root) / program).is_file():
                    subprocess.Popen([Path(root) / program, address])
                    return
    elif sys.platform == "darwin":
        for name in ("Google Chrome", "Microsoft Edge"):
            if subprocess.run(["open", "-a", name, address], capture_output=True).returncode == 0:
                return
    else:
        for name in ("google-chrome", "microsoft-edge", "chromium"):
            if shutil.which(name):
                subprocess.Popen([name, address], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                return
    webbrowser.open(address)


def main() -> None:
    show = "--no-browser" not in sys.argv
    check_tools()

    port = next((p for p in PORTS if is_my_editor(p) or port_is_free(p)), None)
    if port is None:
        raise CannotStart("Other programs are using all the connections my-editor tries. Restart the computer and try again.")
    address = f"http://127.0.0.1:{port}"
    if is_my_editor(port):
        print(f"\nmy-editor is already running at {address}\nIf you just updated it, close its other window first, then start it again.")
        if show:
            open_browser(address)
        return

    if port != PORTS[0]:
        print(f"\nAnother program is using my-editor's usual address, so this time it will be {address}")

    starting = socket.socket()
    try:
        starting.bind(("127.0.0.1", STARTING_PORT))
    except OSError:
        raise CannotStart("It is already getting ready in another window. Wait for that one, and close this window.") from None

    prepare()
    server = subprocess.Popen([VENV_PYTHON, "-m", "backend.server", "--port", str(port)], cwd=HERE)
    try:
        for _ in range(150):
            if is_my_editor(port):
                break
            if server.poll() is not None:
                raise CannotStart("The editor's helper program stopped. The lines above say why.")
            time.sleep(0.2)
        else:
            raise CannotStart("The editor's helper program took too long to start.")
        print(f"\nmy-editor is running at {address}")
        starting.close()
        print("Only this computer can reach it.")
        print("Keep this window open while you edit. To stop the editor, close this window.\n")
        if show:
            open_browser(address)
        if server.wait() != 0:
            raise CannotStart("The editor's helper program stopped unexpectedly. The lines above say why.\nStart it again to carry on.")
    finally:
        if server.poll() is None:
            server.terminate()
            server.wait()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\nmy-editor has stopped.")
    except CannotStart as problem:
        print(f"\nmy-editor could not start.\n\n{problem}")
        sys.exit(1)
