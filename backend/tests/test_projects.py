import json
import ntpath
import os
from pathlib import Path

import pytest

from backend import locations, projects
from backend.projects import BACKUP_FILE, DAMAGED_FILE, PROJECT_FILE, ProjectError, ProjectStore, SaveConflict


@pytest.fixture
def store(tmp_path):
    return ProjectStore(tmp_path / "My Editor Projects")


def rename(store, made, name, base=1, window="a", overwrite=False):
    return store.save(made["folder"], {**made["project"], "name": name}, base, window, overwrite)


def test_new_project_is_a_folder_with_readable_json(store):
    made = store.create("My first réel 🎬")
    folder = store.root / made["folder"]
    text = (folder / PROJECT_FILE).read_text("utf-8")
    assert "My first réel 🎬" in text and '\n  "formatVersion": 3' in text
    assert {p.name for p in folder.iterdir()} == {PROJECT_FILE, "exports", "cache", "media"}
    assert [t["name"] for t in made["project"]["tracks"]] == [
        "Captions", "Video 1", "Video 2", "Video 3", "Voice 1", "Voice 2", "Voice 3", "Audio 1", "Audio 2", "Audio 3",
    ]


def test_save_and_reopen_after_restart(store):
    made = store.create("One")
    assert rename(store, made, "Two")["revision"] == 2
    again = ProjectStore(store.root)
    assert again.open("One")["project"]["name"] == "Two"
    assert [p["name"] for p in again.list()] == ["Two"]


def test_same_name_never_overwrites(store):
    assert store.create("Reel")["folder"] == "Reel"
    assert store.create("Reel", allow_same_name=True)["folder"] == "Reel (2)"
    with pytest.raises(ProjectError, match="already have"):
        store.create("reel")


def test_failed_create_leaves_nothing_behind(store, monkeypatch):
    monkeypatch.setattr(projects.os, "fsync", lambda _: (_ for _ in ()).throw(OSError("disk full")))
    with pytest.raises(OSError):
        store.create("Full")
    assert not list(store.root.iterdir())


def test_open_clears_unfinished_writes(store):
    store.create("Tidy")
    leftover = store.root / "Tidy" / "project.json.abc.tmp"
    leftover.write_text("{")
    store.open("Tidy")
    assert not leftover.exists()


@pytest.mark.parametrize("name,folder", [
    ('a/b\\c:d*e?"<>|', "a b c d e"), ("CON", "CON project"), ("nul.txt", "Project nul.txt"),
    ("...", "Project"), ("trailing. ", "trailing"), ("../../etc", "etc"), ("x" * 80, "x" * 60),
])
def test_folder_names_are_safe_on_windows(store, name, folder):
    made = store.create(name)
    assert made["folder"] == folder.strip()
    assert (store.root / made["folder"]).parent == store.root


@pytest.mark.parametrize("name", ["", "   ", "x" * 81])
def test_bad_names_are_refused(store, name):
    with pytest.raises(ProjectError):
        store.create(name)


@pytest.mark.parametrize("folder", ["", ".", "..", "../x", "a/b", "a\\b", "C:", "missing"])
def test_cannot_reach_outside_the_projects_folder(store, folder):
    store.create("One")
    with pytest.raises(ProjectError):
        store.open(folder)


def test_crash_during_write_keeps_the_old_file(store, monkeypatch):
    made = store.create("Safe")
    real = os.replace

    def crash(source, target):
        if Path(target).name == PROJECT_FILE:
            raise OSError("power cut")
        real(source, target)

    monkeypatch.setattr(projects.os, "replace", crash)
    with pytest.raises(OSError):
        rename(store, made, "Never written")
    monkeypatch.undo()
    assert store.open("Safe")["project"]["name"] == "Safe"
    assert not list((store.root / "Safe").glob("*.tmp"))


def test_damaged_file_falls_back_to_safety_copy(store):
    made = store.create("First")
    rename(store, made, "Second")
    rename(store, made, "Third", base=2)
    main = store.root / "First" / PROJECT_FILE
    main.write_text('{"half": ')
    opened = store.open("First")
    assert opened["usedBackup"] and opened["project"]["name"] == "Second"
    rename(store, opened, "Fourth", base=opened["project"]["revision"])
    assert store.open("First")["project"]["name"] == "Fourth"
    assert (main.parent / DAMAGED_FILE).read_text() == '{"half": '
    assert json.loads((main.parent / BACKUP_FILE).read_text())["name"] == "Second"


def test_unreadable_project_is_listed_with_its_problem(store):
    store.create("Good")
    store.create("Bad")
    (store.root / "Bad" / PROJECT_FILE).write_text("[]")
    assert {p["folder"]: bool(p["problem"]) for p in store.list()} == {"Good": False, "Bad": True}


def test_two_windows_do_not_overwrite_each_other(store):
    made = store.create("Shared")
    rename(store, made, "From A", window="a")
    with pytest.raises(SaveConflict):
        rename(store, made, "From B", window="b")
    assert store.open("Shared")["project"]["name"] == "From A"
    rename(store, made, "From B", window="b", overwrite=True)
    assert store.open("Shared")["project"]["name"] == "From B"


def test_repeating_a_save_whose_reply_was_lost_is_fine(store):
    made = store.create("Lost")
    rename(store, made, "New", window="a")
    assert rename(store, made, "New", window="b")["revision"] == 2  # same content: nothing to do
    again = ProjectStore(store.root)  # even if the server restarted in between
    assert rename(again, made, "Newer", window="a")["revision"] == 3


def test_newer_format_is_never_touched(store):
    made = store.create("Future")
    rename(store, made, "Future 2")
    main = store.root / "Future" / PROJECT_FILE
    main.write_text(json.dumps({**json.loads(main.read_text()), "formatVersion": 99}))
    before = main.read_bytes()
    for attempt in (lambda: store.open("Future"), lambda: rename(store, made, "x")):
        with pytest.raises(ProjectError, match="newer version"):
            attempt()
    assert main.read_bytes() == before


def test_old_formats_are_upgraded_step_by_step(store, monkeypatch):
    made = store.create("Old")
    monkeypatch.setitem(projects.UPGRADES, 0, lambda d: {**d, "formatVersion": 1, "name": d["title"]})
    old = {k: v for k, v in made["project"].items() if k != "name"} | {"formatVersion": 0, "title": "Upgraded"}
    assert projects.check_and_upgrade(old)["name"] == "Upgraded"


def test_unknown_fields_survive_a_save(store):
    made = store.create("Extra")
    made["project"]["somethingNew"] = {"keep": True}
    rename(store, made, "Extra 2")
    assert store.open("Extra")["project"]["somethingNew"] == {"keep": True}


def test_media_paths(tmp_path, monkeypatch):
    project = tmp_path / "Projects" / "One"
    assert locations.media_reference(project, tmp_path / "Videos" / "a.mp4") == {
        "path": "../../Videos/a.mp4", "pathKind": "relative"}
    monkeypatch.setattr(locations.os.path, "relpath", ntpath.relpath)
    reference = locations.media_reference(Path("C:/Projects/One"), Path("D:/Videos/a.mp4"))
    assert reference == {"path": "D:/Videos/a.mp4", "pathKind": "absolute"}


@pytest.mark.parametrize("path,kind", [("C:/x.mp4", "relative"), ("/x.mp4", "relative"), ("x.mp4", "absolute")])
def test_media_path_must_match_its_kind(store, path, kind):
    made = store.create("Media")
    made["project"]["media"] = [{"id": "1", "path": path, "pathKind": kind}]
    with pytest.raises(ProjectError):
        rename(store, made, "x")


def test_onedrive_documents_are_avoided(tmp_path, monkeypatch):
    monkeypatch.delenv("MY_EDITOR_PROJECTS", raising=False)
    monkeypatch.setattr(locations.Path, "home", lambda: tmp_path)
    monkeypatch.setattr(locations, "documents_folder", lambda: tmp_path / "OneDrive - Work" / "Documents")
    assert locations.projects_folder() == tmp_path / "My Editor Projects"
    monkeypatch.setattr(locations, "documents_folder", lambda: tmp_path / "Documents")
    assert locations.projects_folder() == tmp_path / "Documents" / "My Editor Projects"
