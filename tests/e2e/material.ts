import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { python, root, type Server } from "./editor";

const folder = path.join(tmpdir(), "my-editor-test-material-1");

/** The test videos, made once and then reused. */
export function material(name: string): string {
  if (!existsSync(folder)) {
    const making = `${folder}-${process.pid}`;
    execFileSync(python, ["-m", "backend.tests.material", making], { cwd: root });
    try { renameSync(making, folder); } catch { rmSync(making, { recursive: true, force: true }); } // Another worker was faster.
  }
  mkdirSync(folder, { recursive: true });
  return path.join(folder, name);
}

const post = async (url: string, body: unknown = {}, method = "POST") => {
  const reply = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await reply.json();
  if (!reply.ok) throw new Error(data.message);
  return data;
};

export async function finished(server: Server, folder: string, id: string) {
  for (let tries = 0; tries < 600; tries++) {
    const job = (await (await fetch(`${server.url}/api/projects/${folder}/jobs`)).json()).find((j: { id: string }) => j.id === id);
    if (job.state === "done") return job.result;
    if (job.state === "failed") throw new Error(job.message);
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error("Took too long");
}

/** Two videos and their two sounds, trimmed and shifted differently, so that every flash and beep lands on one frame. */
export async function makeSyncProject(server: Server, speed?: number) {
  const { folder, project } = await post(`${server.url}/api/projects`, { name: "Sync" });
  const jobs = await post(`${server.url}/api/projects/${folder}/import`, { paths: [material("tall.mp4"), material("wide.mp4")] });
  const [tall, wide] = [await finished(server, folder, jobs[0].id), await finished(server, folder, jobs[1].id)];
  for (const job of jobs) await fetch(`${server.url}/api/jobs/${job.id}`, { method: "DELETE" });
  const clip = (id: string, mediaId: string, start: number, from: number, length: number, link: string) =>
    ({ id, mediaId, start, in: from, length, volume: 1, muted: false, fit: "fit", link });
  project.media = [tall, wide];
  const put = (track: string, c: object) => project.tracks.find((t: { id: string }) => t.id === track).clips.push(c);
  if (speed) for (const track of ["video-1", "audio-1"]) put(track, { ...clip(track, tall.id, 0, 0, 75, "a"), speed });
  else {
  put("video-1", clip("v1", tall.id, 0, 15, 270, "a"));
  put("audio-1", clip("a1", tall.id, 0, 15, 270, "a"));
  put("video-2", clip("v2", wide.id, 15, 30, 240, "b"));
  put("audio-2", clip("a2", wide.id, 15, 30, 240, "b"));
  }
  await post(`${server.url}/api/projects/${folder}`, { project, baseRevision: 1, window: "test" }, "PUT");
  return folder as string;
}

export async function exportProject(server: Server, folder: string): Promise<{ file: string; bytes: number }> {
  const job = await post(`${server.url}/api/projects/${folder}/export`);
  return finished(server, folder, job.id);
}

export const inspectExport = (file: string, ...pairs: (string | number)[]) =>
  JSON.parse(execFileSync(python, ["-m", "backend.tests.check_export", file, ...pairs.map(String)], { cwd: root }).toString());
