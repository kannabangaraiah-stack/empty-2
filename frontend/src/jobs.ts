/** Follows the helper program's background work: imports, remaking preview copies, and exports. */
import { api, type Job } from "./api";
import { player } from "./player/player";
import type { Media, Project } from "./project";
import { edit, getState, onChange, save, say, set } from "./store";
import { followsRules } from "./timeline";

const POLL_MS = 400;
/** Imports that take the place of a file that went missing: job id, then the old media id. */
const replacing = new Map<string, string>();
let folder: string | null = null;
let polling: number | undefined;

const isActive = (job: Job) => job.state === "waiting" || job.state === "working";
export const exportJob = (jobs: Job[]) => jobs.findLast((j) => j.kind === "export");
export const importJobs = (jobs: Job[]) => jobs.filter((j) => j.kind === "import");

/** When a project opens: check its files, remake lost preview copies, and pick up work that is still going. */
onChange(() => {
  if (getState().folder === folder) return;
  folder = getState().folder;
  clearTimeout(polling);
  if (folder) void checkFiles(folder);
});

async function checkFiles(opened: string) {
  try {
    await poll();
    if (opened !== folder) return;
    const files = await api.files(opened);
    if (opened !== folder) return;
    set({ files: Object.fromEntries(files.map((f) => [f.id, f])) });
    const missing = files.filter((f) => !f.original).length;
    if (missing) say(`${missing === 1 ? "1 original file" : `${missing} original files`} cannot be found. See the Library.`, true);
    const lost = files.filter((f) => f.original && !f.ready);
    for (const file of lost) await api.prepare(opened, file.id);
    if (lost.length) await poll();
  } catch { /* The save status already says when the helper program is not running. */ }
}

async function poll() {
  clearTimeout(polling);
  const asked = folder;
  if (!asked) return;
  try {
    const jobs = await api.jobs(asked);
    if (asked !== folder) return;
    const before = getState().jobs;
    for (const job of jobs) if (job.state === "done" && job.kind === "import") await finishImport(asked, job);
    if (asked !== folder) return;
    set({ jobs: jobs.filter((j) => !(j.kind === "import" && (j.state === "done" || j.state === "cancelled"))) });
    const was = exportJob(before), now = exportJob(jobs);
    if (was && now && isActive(was) && now.state === "done") { chime(); say(`Export finished: ${now.result.name}`); }
    if (was && now && isActive(was) && now.state === "failed") say(now.message, true);
    if (jobs.some(isActive)) polling = window.setTimeout(poll, POLL_MS);
  } catch {
    if (asked !== folder) return;
    // The helper program stopped, and its background work with it.
    const stopped = "The editor's helper program stopped. Run start.bat again, then retry.";
    set({ jobs: getState().jobs.map((j) => (isActive(j) ? { ...j, state: "failed", message: stopped } : j)) });
  }
}

async function finishImport(from: string, job: Job) {
  await api.forget(job.id).catch(() => {});
  if (from !== folder) return;
  const media = job.result as Media;
  const old = replacing.get(job.id);
  replacing.delete(job.id);
  const project = getState().project!;
  set({ files: { ...getState().files, [media.id]: { id: media.id, original: true, ready: true } } });
  if (project.media.some((m) => m.id === media.id)) return player.forget(media.id); // Its preview copy was remade.
  if (old) return replace(project, old, media);
  const same = project.media.find((m) => m.path === media.path);
  if (same) return say(`${same.name} is already in the Library.`);
  edit((p) => ({ ...p, media: [...p.media, media] }));
  say(`Imported ${media.name}.`);
}

function replace(project: Project, old: string, media: Media) {
  const next: Project = {
    ...project,
    media: project.media.map((m) => (m.id === old ? media : m)),
    tracks: project.tracks.map((t) => ({ ...t, clips: t.clips.map((c) => (c.mediaId === old ? { ...c, mediaId: media.id } : c)) })),
  };
  const was = project.media.find((m) => m.id === old);
  if (!was) return;
  if (was.kind !== media.kind || !followsRules(next)) return say(`${media.name} does not match ${was.name}. It is a different kind of file, or too short.`, true);
  edit(() => next);
  say(`Found ${media.name}.`);
}

export async function importFiles(replace?: string) {
  const into = folder;
  const paths = await api.pick("files", replace ? "Find the missing file" : "Choose videos, sounds or photos");
  if (!paths.length || !into || into !== folder) return;
  const jobs = await api.import(into, replace ? paths.slice(0, 1) : paths);
  if (replace) replacing.set(jobs[0].id, replace);
  await poll();
}

/** Files dragged in from another window. The browser hides where they came from, so the project keeps copies. */
export async function importDropped(files: File[]) {
  const into = folder;
  if (!into) return say("Create or open a project first. Then drag files in.", true);
  for (const [n, file] of files.entries()) {
    if (into !== folder) return;
    say(`Copying ${file.name} into the project${files.length > 1 ? ` (${n + 1} of ${files.length})` : ""}.`);
    try { await api.upload(into, file); } catch (error) { say((error as Error).message, true); }
    void poll();
  }
}

export async function startExport() {
  const from = folder;
  if (!from || !(await save()) || from !== folder) return;
  const old = exportJob(getState().jobs);
  if (old) await api.forget(old.id).catch(() => {});
  audio ??= new AudioContext(); // Made during the click, because browsers allow sound only after one.
  await api.export(from);
  await poll();
}

export async function dismiss(id: string) {
  await api.forget(id).catch(() => {});
  replacing.delete(id);
  set({ jobs: getState().jobs.filter((j) => j.id !== id) });
}

export async function cancel(id: string) {
  await api.cancel(id);
  await poll();
}

let audio: AudioContext | null = null;
/** Two soft notes when an export is ready. */
function chime() {
  if (!audio) return;
  for (const [n, pitch] of [660, 880].entries()) {
    const at = audio.currentTime + n * 0.18;
    const tone = audio.createOscillator(), volume = audio.createGain();
    tone.frequency.value = pitch;
    volume.gain.setValueAtTime(0.15, at);
    volume.gain.exponentialRampToValueAtTime(0.001, at + 0.4);
    tone.connect(volume).connect(audio.destination);
    tone.start(at);
    tone.stop(at + 0.4);
  }
}
