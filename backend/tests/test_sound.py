"""Speed, even voice level, fades, crossfades and points, measured in real sound."""

import subprocess
from pathlib import Path

import numpy
import pytest

from backend.export import Export
from backend.jobs import Jobs
from backend.media import SAMPLES_PER_FRAME, make_version, measure_voice
from backend.mix import source_frame, stretched
from backend.projects import Evened, ProjectStore
from backend.tests.check_export import inspect_export
from backend.tests.material import FLASHES, beeps, make
from backend.tests.test_media import clip, ffmpeg, prepared, project_with
from backend.tools import Work

RATE = 48000


def pcm(path: Path, sound: numpy.ndarray) -> Path:
    path.write_bytes((numpy.repeat(numpy.asarray(sound)[:, None], 2, 1) * 32767).astype("<i2").tobytes())
    return path


def wav(path: Path, sound: numpy.ndarray, channels: int = 1) -> Path:
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(RATE), "-ac", "1", "-i", "-", "-ac", str(channels), path],
        input=numpy.asarray(sound, "<f4").tobytes(), check=True,
    )
    return path


def tone(seconds: float, level: float = 0.25, pitch: int = 400) -> numpy.ndarray:
    return level * numpy.sin(2 * numpy.pi * pitch * numpy.arange(int(seconds * RATE)) / RATE)


def loudness(path: Path) -> float:
    said = subprocess.run(["ffmpeg", "-hide_banner", "-f", "s16le", "-ar", "48000", "-ac", "2", "-i", path, "-af", "ebur128", "-f", "null", "-"], capture_output=True, text=True).stderr
    return float(said.rsplit("I:", 1)[1].split()[0])


def exported_mix(project, folder, tmp_path) -> tuple[numpy.ndarray, Export]:
    """The sound just before it is packed into the video, left channel."""
    export = Export(project, folder, tmp_path / "x.mp4", folder / "cache" / "mix", Work(), lambda p: None)
    export.temporary.mkdir(parents=True)
    mixed = export.mix_sound()
    return numpy.fromfile(mixed, "<f4").reshape(-1, 2)[:, 0], export


@pytest.mark.parametrize("speed", [0.25, 0.4, 0.5, 0.75, 1.1, 1.5, 2, 3, 4])
def test_speed_keeps_the_pitch_and_the_timing(tmp_path, speed):
    raw = beeps(300, 1000)[:, 0]
    version = tmp_path / "v.pcm"
    make_version(Work(), pcm(tmp_path / "a.pcm", raw), version, speed, None)
    sound = numpy.fromfile(version, "<i2").reshape(-1, 2)[:, 0] / 32768
    assert len(sound) == -(-300 * SAMPLES_PER_FRAME * 100 // round(speed * 100))
    loud = numpy.abs(sound) > 0.15
    for flash in FLASHES:
        # The middle of each beep is judged, because slowing down smears its start.
        middle, reach = (flash + 1.5) / speed * SAMPLES_PER_FRAME, 8 / min(speed, 1) * SAMPLES_PER_FRAME
        first = max(0, int(middle - reach))
        found = numpy.flatnonzero(loud[first : int(middle + reach)]) + first
        away = (found.min() + found.max()) / 2 - middle
        assert abs(away) / SAMPLES_PER_FRAME < (0.6 if speed >= 1 else 1.2), (flash, away / SAMPLES_PER_FRAME)
    pcm(tmp_path / "t.pcm", tone(4, pitch=1000))
    make_version(Work(), tmp_path / "t.pcm", version, speed, None)
    steady = numpy.fromfile(version, "<i2").reshape(-1, 2)[:, 0]
    part = steady[len(steady) // 4 : len(steady) // 4 * 3]
    assert abs(numpy.argmax(numpy.abs(numpy.fft.rfft(part * numpy.hanning(len(part))))) * RATE / len(part) - 1000) < 15


def test_even_voice_level_reaches_its_target_and_changes_nothing_else(tmp_path):
    time = numpy.arange(RATE * 12) / RATE
    speech = numpy.sin(2 * numpy.pi * 180 * time) * (numpy.sin(2 * numpy.pi * 1.5 * time) > -0.3) * (0.5 + 0.5 * numpy.sin(2 * numpy.pi * 0.2 * time) ** 2)
    for level in (0.02, 0.1, 0.5):
        sound = pcm(tmp_path / f"{level}.pcm", speech * level)
        before = sound.read_bytes()
        even = measure_voice(Work(), sound, tmp_path / "log", lambda p: None)
        assert even["target"] == -16
        make_version(Work(), sound, tmp_path / "out.pcm", 1, even)
        assert abs(loudness(tmp_path / "out.pcm") + 16) < 1, level
        assert (tmp_path / "out.pcm").stat().st_size == len(before) and sound.read_bytes() == before
    assert measure_voice(Work(), pcm(tmp_path / "none.pcm", numpy.zeros(RATE * 3)), tmp_path / "log", lambda p: None) is None
    # Overdriven sound measures above 0 LUFS. It must still give numbers that can be saved and used.
    howl = pcm(tmp_path / "howl.pcm", numpy.sign(tone(4, 1, 2500)) * 0.999)
    even = measure_voice(Work(), howl, tmp_path / "log", lambda p: None)
    Evened.model_validate(even)
    make_version(Work(), howl, tmp_path / "out.pcm", 1, even)
    assert loudness(tmp_path / "out.pcm") < -10


def test_silent_files_do_not_stop_the_others_from_being_evened(tmp_path):
    import time
    sounds = [wav(tmp_path / "quiet.wav", tone(3, 0.02)), wav(tmp_path / "nothing.wav", numpy.zeros(RATE * 3))]
    project, folder = project_with(ProjectStore(tmp_path / "p"), sounds, {})
    jobs = Jobs()
    def finish(media):
        job = jobs.even_out(folder.name, folder, media)
        while (now := jobs.get(job["id"]).report())["state"] in ("waiting", "working"):
            time.sleep(0.05)
        return now
    done = finish(project["media"])
    assert done["state"] == "done" and done["result"]["skipped"] == ["nothing.wav"] and "m0" in done["result"]
    failed = finish(project["media"][1:])
    assert failed["state"] == "failed" and "nothing.wav" in failed["message"]
    jobs.stop()


def test_one_channel_recordings_keep_their_loudness(tmp_path):
    _, folder = prepared(wav(tmp_path / "mono.wav", tone(1, 0.5)), tmp_path / "out")
    sound = numpy.fromfile(folder / "audio.pcm", "<i2").reshape(-1, 2)
    assert abs(sound[:, 0].max() - 16384) < 40 and (sound[:, 0] == sound[:, 1]).all()


@pytest.mark.parametrize("speed", [0.25, 0.5, 0.8, 1.35, 2, 4])
def test_export_shows_the_right_picture_at_every_speed(tmp_path, speed):
    source = make(tmp_path / "tall.mp4", frames=150)
    length, begin = min(90, stretched(150, speed) - 20), 7
    project, folder = project_with(ProjectStore(tmp_path / "p"), [source], {
        "video-1": [clip(1, 5, length, begin, speed=speed)], "audio-1": [clip(2, 5, length, begin, speed=speed)],
    })
    Export(project, folder, tmp_path / "out.mp4", folder / "cache" / "x", Work(), lambda p: None).run()
    report = inspect_export(str(tmp_path / "out.mp4"))
    assert report["frames"] == length + 5
    assert report["back"][5:] == [source_frame(begin + n, speed) for n in range(length)]


def test_fades_points_and_crossfades_in_the_export(tmp_path):
    source = wav(tmp_path / "steady.wav", numpy.full(RATE * 10, 0.5))
    project, folder = project_with(ProjectStore(tmp_path / "p"), [source], {
        "audio-1": [
            clip(1, 0, 90, 0, fadeIn=30, points=[{"at": 30, "volume": 1}, {"at": 60, "volume": 0.5}]),
            clip(2, 90, 60, 90, crossfade=20, fadeOut=30, points=[{"at": 60, "volume": 0.5}]),
        ],
    })
    sound, export = exported_mix(project, folder, tmp_path)
    at = lambda frame: float(sound[min(len(sound) - 1, frame * SAMPLES_PER_FRAME)])
    assert abs(at(0)) < 1e-3 and at(15) == pytest.approx(0.5 * numpy.sin(numpy.pi / 4), abs=2e-3) and at(30) == pytest.approx(0.5, abs=2e-3)
    assert at(45) == pytest.approx(0.375, abs=2e-3)
    # One steady sound that was cut in two: the crossfade must not be heard at all.
    assert all(at(f) == pytest.approx(0.25, abs=2e-3) for f in range(70, 119))
    assert abs(at(150)) < 5e-3 and export.too_loud is None


def test_a_mix_that_is_too_loud_is_reported(tmp_path):
    source = wav(tmp_path / "loud.wav", numpy.concatenate([tone(1, 0.3), tone(1, 0.8)]))
    project, folder = project_with(ProjectStore(tmp_path / "p"), [source], {"audio-1": [clip(1, 0, 60)], "audio-2": [clip(2, 0, 60)]})
    sound, export = exported_mix(project, folder, tmp_path)
    assert abs(export.too_loud - 30) <= 1 and export.loudest == pytest.approx(1.6, abs=0.02) and numpy.abs(sound).max() <= 1


def test_music_goes_down_under_a_voice(tmp_path):
    voice = wav(tmp_path / "voice.wav", numpy.concatenate([numpy.zeros(RATE * 2), tone(2, 0.001), tone(1, 0.4), numpy.zeros(RATE * 2)]))
    music = wav(tmp_path / "music.wav", numpy.full(RATE * 7, 0.5))
    project, folder = project_with(ProjectStore(tmp_path / "p"), [voice, music], {
        "voice-1": [clip(1, 0, 210, volume=0.001)], "audio-1": [clip(2, 0, 210, media="m1")],
    })
    next(t for t in project["tracks"] if t["id"] == "audio-1").update(duck=True, duckAmount=0.6)
    sound, _ = exported_mix(project, folder, tmp_path)
    at = lambda frame: float(sound[frame * SAMPLES_PER_FRAME])
    assert at(100) == pytest.approx(0.5, abs=5e-3) and at(135) == pytest.approx(0.2, abs=5e-3) and at(180) == pytest.approx(0.5, abs=5e-3)


def test_versions_are_made_once_and_tidied_away(tmp_path):
    import os
    source = wav(tmp_path / "a.wav", tone(3))
    store = ProjectStore(tmp_path / "p")
    project, folder = project_with(store, [source], {"audio-1": [clip(1, 0, 30, speed=2)]})
    jobs = Jobs()
    cache = folder / "cache" / "m0"
    made, other = jobs.version(cache, 2, None), jobs.version(cache, 0.5, None)
    assert jobs.version(cache, 1, None).name == "audio.pcm" and jobs.version(cache, 2, None) == made != other
    unused, used = jobs.version(cache, 3, None), jobs.version(cache, 0.5, None)
    for version in (unused, used):
        os.utime(version, (0, 0))
    jobs._version_used.pop(unused)
    jobs.version(cache, 0.8, None)  # Making a new one clears away what was not used lately, and only that.
    assert not unused.exists() and used.exists()
    for version in (made, other):
        os.utime(version, (0, 0))
    jobs.tidy(folder.name, folder, project)
    assert made.exists() and not other.exists()
    jobs.stop()
