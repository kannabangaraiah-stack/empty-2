import { execFileSync } from "node:child_process";
import { FPS, type Media, type Project } from "../../frontend/src/project";
import { shapes } from "../../frontend/src/mix";
import * as T from "../../frontend/src/timeline";
import { button, expect, open, projectName, python, root, saveStatus, test } from "./editor";
import { makeSyncProject } from "./material";

/** Random, but the same every time for the same seed, so that a failure can be repeated. */
function dice(seed: number) {
  const next = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  const upTo = (n: number) => Math.floor(next() * n);
  return { upTo, pick: <V>(list: V[]) => list[upTo(list.length)] };
}

const media = (id: string, kind: Media["kind"], frames: number, audioFrames: number): Media =>
  ({ id, kind, frames, audioFrames, name: id, path: id, pathKind: "relative", width: 9, height: 16, alpha: false });
const track = (kind: "captions" | "video" | "voice" | "audio", n: number) => ({ id: `${kind}-${n}`, kind, name: `${kind} ${n}`, clips: [], ...T.NO_CONTROLS });

test("the editing rules hold through 40,000 random attempts, and undo restores every step exactly", () => {
  let edits = 0, refused = 0;
  const results: Project[] = [];
  for (let seed = 1; seed <= 80; seed++) {
    const { upTo, pick } = dice(seed);
    let project = {
      id: "p", name: "p", canvas: { width: 1080, height: 1920, frameRate: FPS }, markers: [],
      media: [media("long", "video", 900, 895), media("short", "video", 40, 0), media("song", "audio", 0, 3000), media("photo", "image", 0, 0)],
      tracks: [track("captions", 1), ...(["video", "voice", "audio"] as const).flatMap((k) => [1, 2, 3].map((n) => track(k, n)))],
    } as Project;
    const history: [Project, string][] = [];
    let copied: T.Clipboard = [];
    for (let n = 0; n < 500; n++) {
      const all = project.tracks.flatMap((t) => t.clips.map((c) => c.id));
      const some = all.length ? [pick(all), ...(upTo(4) ? [] : [pick(all)])] : [];
      const frame = upTo(2500), by = upTo(200) - 100;
      const options: (() => Project)[] = [
        () => T.addMedia(project, pick(project.media).id, upTo(2) ? null : pick(project.tracks).id, frame).project,
        () => T.splitClips(project, upTo(2) ? some : [], frame).project,
        () => T.changeTrack(project, pick(project.tracks).id, { locked: !upTo(6) }),
        () => T.addMarker(project, frame).project,
        () => (copied.length ? T.pasteClips(project, copied, frame).project : project),
        ...(some.length ? [
          () => T.moveClips(project, some, by, upTo(3) - 1).project, () => T.moveClips(project, some, by).project,
          () => T.trimClip(project, some[0], pick(["start", "end"]), by).project,
          () => T.trimClip(project, some[0], pick(["start", "end"]), by).project,
          () => (upTo(3) ? project : T.deleteClips(project, some).project),
          () => T.deleteAndClose(project, some).project,
          () => T.duplicateClips(project, some).project,
          () => T.changeClips(project, some, pick([{ volume: 0.5 }, { muted: true }, { fit: "fill" as const }, { link: null }])),
          () => T.changeSpeed(project, some, pick([0.25, 0.4, 0.75, 1, 1, 1.35, 2, 4])).project,
          () => T.changeFade(project, some, pick(["in", "out"]), upTo(200)),
          () => T.changeCrossfade(project, some[0], upTo(60)).project,
          () => { const near = T.neighbours(project, some[0])[0]; return near ? T.changeCrossfade(project, near.right.id, upTo(60)).project : project; },
          () => T.putPoint(project, some[0], upTo(900), upTo(200) / 100),
          () => { const { points } = T.findClip(project, some[0])!.clip; return points.length ? T.putPoint(project, some[0], upTo(900), 1, pick(points).at) : project; },
          () => T.removePoints(project, some[0], pick([null, 0])),
          () => T.changeTrack(project, pick(project.tracks).id, { duck: !!upTo(2), duckAmount: upTo(10) / 10 }),
          () => { copied = T.copyClips(project, some); return project; },
        ] : []),
      ];
      const before = JSON.stringify(project);
      let next = project;
      try { next = T.settle(pick(options)()); } catch (problem) { if (!(problem instanceof T.Refusal)) throw problem; refused++; }
      if (JSON.stringify(project) !== before) throw new Error(`An edit altered the old version: seed ${seed}, edit ${n}`);
      if (!T.followsRules(next)) throw new Error(`Rules broken: seed ${seed}, edit ${n}`);
      for (const c of next.tracks.flatMap((t) => t.clips))
        if (c.points.some((p, i) => p.at >= (c.points[i + 1]?.at ?? Infinity)) || c.fadeIn + c.fadeOut > c.length) throw new Error(`Bad points or fades: seed ${seed}, edit ${n}`);
      if (next !== project) { history.push([project, before]); project = next; edits++; }
    }
    results.push(project);
    if (history.some(([was, text]) => JSON.stringify(was) !== text)) throw new Error(`An older version changed: seed ${seed}`);
  }
  // The preview and the export work out loudness in two languages. Both must give the same answer for every one of these projects.
  const loud: Record<string, number[]> = Object.fromEntries(["long", "song"].map((id, n) =>
    [id, Array.from({ length: n ? 3000 : 895 }, (_, f) => (Math.floor(f / 40) % 3 ? Math.round(100 + 90 * Math.sin(f)) : 1))]));
  const program = `import json,sys,numpy\nfrom backend.mix import shapes\nd=json.load(sys.stdin)\npeaks={k:numpy.array(v,numpy.uint8) for k,v in d["loud"].items()}\n`
    + `print(json.dumps([{k:[f,numpy.round(c,5).tolist()] for k,(f,c) in shapes(p,peaks).items()} for p in d["projects"]]))`;
  const answers = JSON.parse(execFileSync(python, ["-c", program], { cwd: root, input: JSON.stringify({ projects: results, loud }), maxBuffer: 2 ** 29 }).toString());
  let compared = 0;
  results.forEach((project, n) => {
    const mine = shapes(project, (id) => loud[id] && Uint8Array.from(loud[id]));
    expect([...mine.keys()].sort()).toEqual(Object.keys(answers[n]).sort());
    for (const [id, { first, curve }] of mine) {
      const [theirFirst, theirs] = answers[n][id];
      if (first !== theirFirst || curve.length !== theirs.length || curve.some((v, i) => Math.abs(v - theirs[i]) > 3e-5)) throw new Error(`Preview and export differ: project ${n}, clip ${id}`);
      compared += curve.length;
    }
  });
  console.log(`${compared} loudness values compared`);
  expect(compared).toBeGreaterThan(50_000);
  console.log(`${edits} edits made, ${refused} politely refused`);
  expect(edits).toBeGreaterThan(15_000);
});

for (const seed of [1, 2, 3]) {
  test(`a bot makes 250 random edits on the real screen, set ${seed}`, async ({ editor, server }) => {
    test.setTimeout(100_000);
    const folder = await makeSyncProject(server);
    await open(editor, "Sync");
    await expect(projectName(editor)).toHaveText("Sync");
    const { upTo, pick } = dice(seed);
    const saved = () => expect(saveStatus(editor)).toContainText("Saved", { timeout: 15_000 });
    /** The project's contents, without the counters that change with every save. */
    const contents = () => { const { revision, savedAt, savedBy, ...rest } = server.read(folder); return rest; };
    const first = contents();
    const timeline = editor.getByRole("group", { name: "Timeline tracks" });
    let undoable = 0;
    for (let n = 1; n <= 250; n++) {
      const what = upTo(20);
      if (what < 14) {
        await timeline.focus();
        await editor.evaluate((f) => window.myEditorPlayer.seek(f), upTo(500));
        const key = pick(["s", "s", "Delete", "Shift+Delete", "Control+c", "Control+v", "Control+v", "Control+x", "Control+d", "m", ".", ",", ".", "Alt+ArrowLeft",
          "Alt+ArrowRight", "Alt+ArrowUp", "Alt+ArrowDown", "[", "]", "Control+z", "Control+z", "Control+Shift+z", "ArrowUp", "ArrowDown", "Space", "n", "=", "-", "\\", "Control+a"]);
        await editor.keyboard.press(key);
      } else if (what === 14) {
        // The controls on the right: speed, fades, points, volume, even level and lowering music.
        const inputs = editor.locator(".settings input[type=range]:not([disabled])"), buttons = editor.locator(".settings .fields .tool:not([aria-disabled])");
        const [sliders, count] = [await inputs.count(), await buttons.count()];
        if (sliders && upTo(3)) await inputs.nth(upTo(sliders)).press(pick(["ArrowLeft", "ArrowRight", "PageUp", "PageDown", "End"]));
        else if (count) await buttons.nth(upTo(count)).click({ force: true });
        else await editor.locator("button.track-name").nth(upTo(9)).click({ force: true });
      } else if (what < 16) {
        await editor.locator(".media-row .tool").first().click();
      } else if (what < 19) {
        const all = await editor.locator(".clip").all();
        const box = all.length ? await pick(all).boundingBox() : null;
        const area = (await editor.locator(".tracks").boundingBox())!;
        if (box && box.x > area.x + 236 && box.y > area.y + 30 && box.x < area.x + area.width - 20 && box.y < area.y + area.height - 40) {
          await editor.mouse.move(box.x + pick([3, Math.min(box.width / 2, 200)]), box.y + 15);
          await editor.mouse.down();
          await editor.mouse.move(box.x + upTo(300) - 100, box.y + upTo(120) - 50, { steps: 3 });
          await editor.mouse.up();
        }
      } else {
        await editor.locator(".track-head .tool").nth(upTo(8)).click({ force: true });
      }
      if (n % 80 === 0) { // Close and reopen halfway: nothing may be lost.
        await saved();
        const before = contents();
        await editor.reload();
        await expect(projectName(editor)).toHaveText("Sync");
        await saved();
        expect(contents()).toEqual(before);
        undoable = 0;
      }
    }
    await saved();
    // Undo everything since the last reopening, then redo it all: exactly the same project must come back.
    const end = contents();
    while ((await button(editor, "Undo").getAttribute("aria-disabled")) !== "true") { await button(editor, "Undo").click(); undoable++; }
    for (let n = 0; n < undoable; n++) await button(editor, "Redo").click();
    await saved();
    await expect.poll(contents).toEqual(end);
    expect(first.media).toEqual(end.media.filter((m: Media) => first.media.some((f: Media) => f.id === m.id)));
  });
}
