/** Follows the helper program's background work: imports, remaking preview copies, and exports. */
import { api, type Job } from "./api";
import { player } from "./player/player";
import { clipEnd, isSound, timeText, type Clip, type Evened, type Media, type Project } from "./project";
import { edit, getState, onChange, save, say, set } from "./store";
import { addMedia, findClip, followsRules } from "./timeline";

const POLL_MS = 400;
/** Imports that take the place of a file that went missing: job id, then the old media id. */
const replacing = new Map<string, string>();
/** Your recordings on their way into the project: job id, then the frame where they start. */
const recordings = new Map<string, number>();
/** Voices being measured: job id, then the clips to even out. */
const voices = new Map<string, { ids: string[]; all: Set<string> }>();
const RETRY_MS = 3000;
let folder: string | null = null;
let visit = 0;
let polling: number | undefined;
let asking = false;
/** Finished imports already dealt with, in case the helper program lists one again. */
const handled = new Set<string>();

const isActive = (job: Job) => job.state === "waiting" || job.state === "working";
export const exportJob = (jobs: Job[]) => jobs.findLast((j) => j.kind === "export");
export const levelJob = (jobs: Job[]) => jobs.find((j) => j.kind === "level" && isActive(j));
export const importJobs = (jobs: Job[]) => jobs.filter((j) => j.kind === "import");

/** When a project opens: check its files, remake lost preview copies, and pick up work that is still going. */
onChange(() => {
  if (getState().folder === folder && getState().visit === visit) return;
  ({ folder, visit } = getState());
  clearTimeout(polling);
  if (folder) void checkFiles(folder);
});

async function checkFiles(opened: string) {
  try {
    await poll();
    if (opened !== folder) return;
    const files = await api.files(opened);
    if (opened !== folder) return;
    set({ files: { ...getState().files, ...Object.fromEntries(files.map((f) => [f.id, f])) } });
    const missing = files.filter((f) => !f.original).length;
    if (missing) say(`${missing === 1 ? "1 original file" : `${missing} original files`} cannot be found. See the Library.`, true);
    const lost = files.filter((f) => f.original && !f.ready);
    for (const file of lost) await api.prepare(opened, file.id);
    if (lost.length) await poll();
  } catch { /* The save status already says when the helper program is not running. */ }
}

/** Asks how the work is going, and keeps asking until all of it has ended. Only one of these runs at a time. */
async function poll(): Promise<void> {
  clearTimeout(polling);
  const asked = folder;
  if (!asked) return;
  if (asking) { polling = window.setTimeout(poll, 50); return; }
  asking = true;
  let again = 0;
  try {
    const jobs = await api.jobs(asked);
    if (asked === folder) {
      for (const job of jobs) {
        if (job.state === "done" && job.kind === "import") finishImport(job);
        if (job.kind === "level" && !isActive(job)) finishLevel(job);
      }
      const before = getState().jobs;
      const known = new Set(jobs.map((j) => j.id));
      // Work that was going and is now unknown: the helper program was restarted.
      const lost = before.filter((j) => isActive(j) && !known.has(j.id) && !handled.has(j.id))
        .map((j) => ({
          ...j, state: "failed" as const, message: recordings.has(j.id)
            ? "The editor's helper program stopped. Your recording is safe in the project's media folder. Press Import and choose it there."
            : "This was interrupted, because the editor's helper program stopped. Please try again.",
        }));
      const unmeasured = lost.find((j) => j.kind === "level");
      if (unmeasured) say(unmeasured.message, true);
      set({ jobs: [...jobs.filter((j) => j.kind === "level" ? isActive(j) : !(j.kind === "import" && (j.state === "done" || j.state === "cancelled"))), ...lost.filter((j) => j.kind !== "level"), ...before.filter((j) => j.state === "failed" && !known.has(j.id))] });
      const was = exportJob(before), now = exportJob(jobs);
      if (was && now && isActive(was) && now.state === "done") { chime(); say(`Export finished: ${now.result.name}${now.result.tooLoudAt != null ? ". The sound was too loud in places. See the message on the right." : ""}`); }
      if (was && now && isActive(was) && now.state === "failed") say(now.message, true);
      if (jobs.some(isActive)) again = POLL_MS;
    }
  } catch {
    // Perhaps only a hiccup, or the laptop was asleep. The work may still be going, so ask again.
    if (asked === folder && getState().jobs.some(isActive)) again = RETRY_MS;
  } finally {
    asking = false;
  }
  if (again) { clearTimeout(polling); polling = window.setTimeout(poll, again); }
}

function finishImport(job: Job) {
  if (handled.has(job.id)) return;
  handled.add(job.id);
  void api.forget(job.id).catch(() => {});
  const media = job.result as Media;
  const old = replacing.get(job.id);
  replacing.delete(job.id);
  const project = getState().project!;
  set({ files: { ...getState().files, [media.id]: { id: media.id, original: true, ready: true } } });
  const known = project.media.find((m) => m.id === media.id);
  if (known) { // Its preview copy was remade. If the original was changed by another program, its length may be new.
    player.forget(media.id);
    const swap = (p: Project): Project => ({ ...p, media: p.media.map((m) => (m.id === media.id ? { ...media, name: m.name } : m)) });
    if ((["frames", "audioFrames", "width", "height", "alpha"] as const).every((k) => known[k] === media[k])) return;
    if (followsRules(swap(project))) return edit(swap, { keepRedo: true });
    return say(`${known.name} has changed and is now shorter than its clips. Shorten or delete those clips before you export.`, true);
  }
  if (old) return replace(project, old, media);
  const same = project.media.find((m) => m.path === media.path);
  if (same) return say(`${same.name} is already in the Library.`);
  const start = recordings.get(job.id);
  recordings.delete(job.id);
  if (start !== undefined) return placeRecording(media, start);
  edit((p) => ({ ...p, media: [...p.media, media] }), { keepRedo: true });
  say(`Imported ${media.name}.${media.pathKind === "absolute" ? " It is on a different drive, so keep that drive connected and do not move the file." : ""}`);
}

/** Puts a new recording on a Voice track. One Undo takes back all of it. */
function placeRecording(media: Media, start: number) {
  const known = { ...getState().project!, media: [...getState().project!.media, media] };
  const open = known.tracks.filter((t) => t.kind === "voice" && !t.locked);
  const track = open.find((t) => !t.clips.some((c) => c.start < start + media.audioFrames && clipEnd(c) > start)) ?? open[0];
  if (!track) {
    edit(() => known);
    return say(`${media.name} is in the Library. It is not on the timeline, because all Voice tracks are locked.`, true);
  }
  const added = addMedia(known, media.id, track.id, start);
  edit(() => added.project, { select: added.select });
  requestAnimationFrame(() => document.querySelector(`[data-clip="${added.select[0]}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" }));
  const { clip } = findClip(added.project, added.select[0])!;
  say(`Added ${media.name} to ${track.name}, at ${timeText(clip.start, true)}.${clip.start !== start ? " Its own place was taken, so it went to the nearest free spot." : ""}`);
}

export async function importRecording(sound: Blob, start: number) {
  const into = folder, { project } = getState();
  if (!into || !project) throw new Error("Open a project first.");
  let n = 1;
  while (project.media.some((m) => m.name === `Voice-over ${n}.wav`)) n++;
  const job = await api.upload(into, new File([sound], `Voice-over ${n}.wav`));
  recordings.set(job.id, start);
  if (into === folder) set({ jobs: [...getState().jobs, job] });
  void poll();
}

export async function evenOut(ids: string[]) {
  const into = folder, { project } = getState();
  if (!into || !project) return;
  // The helper program reads the project file, so it has to know about the newest sounds.
  if (!(await save()) || into !== folder) return;
  const media = [...new Set(ids.map((id) => findClip(project, id)?.clip.mediaId).filter((id) => id !== undefined))];
  const job = await api.even(into, media);
  if (into !== folder) return;
  voices.set(job.id, { ids, all: new Set(project.tracks.flatMap((t) => t.clips.map((c) => c.id))) });
  set({ jobs: [...getState().jobs, job] });
  say("Listening to your voice clips to measure how loud they are.");
  await poll();
}

function finishLevel(job: Job) {
  if (handled.has(job.id)) return;
  handled.add(job.id);
  void api.forget(job.id).catch(() => {});
  const asked = voices.get(job.id);
  voices.delete(job.id);
  if (job.state === "failed") return say(job.message, true);
  if (job.state !== "done") return;
  if (!asked) return say("The page was refreshed while your voice was being measured. Please press Even voice level again.", true);
  const { skipped = [], ...measured } = job.result as unknown as Record<string, Evened> & { skipped?: string[] };
  // Clips that were split off or copied while this was going on count too.
  const wanted = (c: Clip) => measured[c.mediaId] && (asked.ids.includes(c.id) || !asked.all.has(c.id));
  let count = 0;
  const update = (p: Project): Project => ({ ...p, tracks: p.tracks.map((t) => (t.locked || !isSound(t) || !t.clips.some(wanted) ? t
    : { ...t, clips: t.clips.map((c) => (wanted(c) ? (count++, { ...c, even: measured[c.mediaId] }) : c)) })) });
  update(getState().project!);
  const changed = count;
  if (!changed) return say("The voice level was not changed, because those clips are gone or their track is locked.", true);
  edit(update, { keepRedo: true });
  say(`${changed === 1 ? "This clip's file now plays" : `${changed} clips now play`} at about the same loudness as your other evened voices.`
    + `${skipped.length ? ` Skipped, because it is silent or too short: ${skipped.join(", ")}.` : ""} Undo brings the old level back.`);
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

let starting = false;
export async function startExport() {
  if (starting) return;
  starting = true;
  try { await requestExport(); } finally { starting = false; }
}

async function requestExport() {
  const from = folder;
  if (!from || !(await save()) || from !== folder) return;
  const old = exportJob(getState().jobs);
  if (old) await api.forget(old.id).catch(() => {});
  audio ??= new AudioContext(); // Made during the click, because browsers allow sound only after one.
  const job = await api.export(from);
  if (from !== folder) return;
  set({ jobs: [...getState().jobs.filter((j) => j.kind !== "export"), job] });
  say("Export started. You can keep editing.");
  await poll();
}

export async function dismiss(id: string) {
  await api.forget(id).catch(() => {});
  replacing.delete(id);
  set({ jobs: getState().jobs.filter((j) => j.id !== id) });
}

export async function cancel(id: string) {
  await api.cancel(id);
  say("Cancelled.");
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
