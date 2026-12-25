import { Check, FilePlus2, FolderOpen, FolderX, Minus, Plus, X, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { action, ACTIONS, run, type ActionName } from "./actions";
import { api, type ProjectSummary } from "./api";
import { MAX_NAME } from "./project";
import { getState, set, useEditor } from "./store";
import { PlainButton, ToolButton } from "./ToolButton";
import { useTooltip } from "./tooltip";

/** Closes what is on top: a dialog first, then a question. Never while its work is still running. */
function close() {
  const { busy, dialog } = getState();
  if (!busy) set(dialog ? { dialog: null } : { question: null });
}

export function Dialogs() {
  const { dialog, question, project, folder } = useEditor();
  if (dialog === "new")
    return <NameDialog key="new" title="New project" label="Project name" button="Create project" icon={FilePlus2} start="" name="project.create" />;
  if (dialog === "rename")
    return <NameDialog key="rename" title="Rename project" label="New name" button="Rename" icon={Check} start={project?.name ?? ""} name="project.rename" />;
  if (dialog === "open") return <OpenDialog />;
  if (dialog === "settings") return <SettingsDialog />;
  if (dialog === "shortcuts") return <ShortcutsDialog />;
  if (question === "conflict")
    return (
      <Question key="conflict" title="This project was changed in another window" choices={["project.useOther", "project.keepMine"]}>
        Two windows have different versions. Which one do you want to keep?
      </Question>
    );
  if (question === "missing")
    return (
      <Question key="missing" title="The project's folder cannot be found" choices={["project.close", "project.saveAsNew"]}>
        The folder "{folder}" was moved, renamed or deleted, so your latest changes are not saved. You can put the folder back and
        press Save, or save everything as a new project.
      </Question>
    );
  return null;
}

/** The browser's own dialog element keeps keyboard focus inside and closes with Esc. */
function Dialog({ title, describedBy, children }: { title: string; describedBy?: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const project = getState().project?.id;
    const el = ref.current!;
    if (!el.open) el.showModal();
    return () => {
      el.close();
      // A newly opened project is ready for editing. The button that opened this may also be gone by now.
      const stay = before && before !== document.body && before.isConnected && getState().project?.id === project;
      (stay ? before : document.querySelector<HTMLElement>(getState().project ? ".tracks" : ".topbar button"))?.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog ref={ref} aria-labelledby="dialog-title" aria-describedby={describedBy} onCancel={(e) => { e.preventDefault(); close(); }}
      // Browsers let a second Esc skip onCancel, so Esc is handled here as well.
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } }}>
      <h2 id="dialog-title">{title}</h2>
      {children}
    </dialog>
  );
}

/** Runs something that can fail, and keeps the reason to show inside the dialog. */
function useAttempt() {
  const [problem, setProblem] = useState<string | null>(null);
  const attempt = async (work: () => unknown) => {
    if (getState().busy) return;
    set({ busy: true });
    setProblem(null);
    try { await work(); } catch (error) { setProblem((error as Error).message); } finally { set({ busy: false }); }
  };
  return { problem, attempt };
}

const Problem = ({ text }: { text: string | null }) => <p role="alert" id="dialog-problem" className="problem">{text}</p>;
const Cancel = () => <PlainButton icon={X} label="Cancel" tip="Close without changing anything." shortcut="Esc" onClick={close} />;

function NameDialog({ title, label, button, icon, start, name }: {
  title: string; label: string; button: string; icon: LucideIcon; start: string; name: ActionName;
}) {
  const [text, setText] = useState(start);
  const { problem, attempt } = useAttempt();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.select(), []);
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void attempt(async () => {
      if (!text.trim()) throw new Error("Please type a name for the project.");
      await run(name, text);
      set({ dialog: null });
    });
  };
  return (
    <Dialog title={title}>
      <form onSubmit={onSubmit} noValidate>
        <label htmlFor="project-name">{label}</label>
        <input id="project-name" ref={input} autoFocus autoComplete="off" maxLength={MAX_NAME} placeholder="For example: Friday reel"
          aria-invalid={problem ? true : undefined} aria-describedby={problem ? "dialog-problem" : undefined}
          value={text} onChange={(e) => setText(e.target.value)} />
        <Problem text={problem} />
        <div className="dialog-buttons">
          <Cancel />
          <PlainButton primary icon={icon} label={button} tip="Use this name." shortcut="Enter" />
        </div>
      </form>
    </Dialog>
  );
}

function OpenDialog() {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [location, setLocation] = useState("");
  const { problem, attempt } = useAttempt();
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    void attempt(async () => {
      setProjects(await api.list());
      setLocation((await api.health()).projectsFolder);
    });
  }, []);
  useEffect(() => list.current?.querySelector("button")?.focus(), [projects]);
  return (
    <Dialog title="Open a project">
      {projects?.length === 0 && <p>You have no projects yet.</p>}
      {projects && projects.length > 0 && (
        <ul className="project-list" ref={list}>
          {projects.map((p) => <ProjectItem key={p.folder} item={p} open={() => void attempt(() => run("project.openFolder", p.folder))} />)}
        </ul>
      )}
      {location && <p className="hint">Projects are kept in: {location}</p>}
      <Problem text={problem} />
      <div className="dialog-buttons">
        <Cancel />
        {projects?.length === 0 && (
          <PlainButton primary icon={FilePlus2} label="New project" tip="Make your first project." onClick={() => set({ dialog: "new" })} />
        )}
      </div>
    </Dialog>
  );
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

function ProjectItem({ item: { folder, name, savedAt, problem }, open }: { item: ProjectSummary; open: () => void }) {
  const isOpen = useEditor().folder === folder;
  const { props, tip } = useTooltip(problem ?? "Open this project.");
  return (
    <li>
      <button type="button" className="tool" aria-disabled={problem ? true : undefined} onClick={() => !problem && open()} {...props}>
        <FolderOpen size={16} aria-hidden />
        <span className="project-item">
          <span>{name}{isOpen && " (open now)"}</span>
          <span className="hint">{problem ?? `Saved ${when(savedAt)}`}{folder !== name && `, folder "${folder}"`}</span>
        </span>
      </button>
      {tip}
    </li>
  );
}

function Question({ title, choices, children }: { title: string; choices: [ActionName, ActionName]; children: ReactNode }) {
  const { problem, attempt } = useAttempt();
  return (
    <Dialog title={title} describedBy="question">
      <p id="question">{children}</p>
      <Problem text={problem} />
      <div className="dialog-buttons">
        <PlainButton icon={X} label="Decide later" tip="Close this question. Your changes stay unsaved until you answer." shortcut="Esc" onClick={close} />
        {choices.map((name, i) => {
          const { icon, label, tip } = action(name);
          return <PlainButton key={name} {...{ icon, label, tip }} primary={i === 1} onClick={() => void attempt(() => run(name))} />;
        })}
      </div>
    </Dialog>
  );
}

const Done = () => <PlainButton primary icon={Check} label="Done" tip="Close this box." shortcut="Esc" onClick={close} />;

function SettingsDialog() {
  const { settings } = useEditor();
  const { problem, attempt } = useAttempt();
  const change = (input: object) => void attempt(() => run("settings.change", input));
  const { uiSize, reduceMotion, exportFolder } = settings;
  return (
    <Dialog title="Settings">
      <div className="setting">
        <span id="ui-size" role="status">Size of the editor: {uiSize}%</span>
        <div className="buttons" role="group" aria-labelledby="ui-size">
          <PlainButton icon={Minus} label="Smaller" tip="Make everything smaller." reason={uiSize <= 90 ? "This is the smallest size." : null}
            onClick={() => uiSize > 90 && change({ uiSize: uiSize - 10 })} />
          <PlainButton icon={Plus} label="Larger" tip="Make everything larger." reason={uiSize >= 150 ? "This is the largest size." : null}
            onClick={() => uiSize < 150 && change({ uiSize: uiSize + 10 })} />
        </div>
      </div>
      <label className="choice setting">
        <input type="checkbox" checked={reduceMotion} onChange={(e) => change({ reduceMotion: e.target.checked })} />
        <span>Reduce motion<span className="hint">Turns off moving decorations in the editor. Your videos are not affected.</span></span>
      </label>
      <div className="setting">
        <span>Finished videos go to</span>
        <p className="path">{exportFolder || "The exports folder inside each project"}</p>
        <div className="buttons">
          <PlainButton icon={FolderOpen} label="Choose folder" tip="Choose where finished videos are saved." onClick={() => void attempt(() => run("settings.pickExportFolder"))} />
          {exportFolder && <PlainButton icon={FolderX} label="Use project folder" tip="Go back to saving finished videos inside each project." onClick={() => change({ exportFolder: "" })} />}
        </div>
      </div>
      <Problem text={problem} />
      <div className="dialog-buttons">
        <ToolButton name="view.shortcuts" />
        <Done />
      </div>
    </Dialog>
  );
}

/** Some buttons are named by where they sit on the screen. In a list they need a fuller name. */
const FULL_NAMES: Partial<Record<ActionName, string>> = {
  "playback.toggle": "Play or pause", "playback.previousFrame": "Back one frame", "playback.nextFrame": "Forward one frame",
  "playback.previousCut": "Previous cut", "playback.nextCut": "Next cut", "playback.start": "Jump to the beginning", "playback.end": "Jump to the end",
  "clip.deleteAndClose": "Delete and close gap", "clip.cut": "Cut out (then paste)", "clip.trimStart": "Trim the start to the playhead",
  "clip.trimEnd": "Trim the end to the playhead", "timeline.snapping": "Snapping on or off", "timeline.fit": "Fit the whole video on the timeline",
  "marker.add": "Add a marker", "voice.record": "Record your voice: open, start, stop",
};

function ShortcutsDialog() {
  const all = (Object.keys(ACTIONS) as ActionName[]).filter((name) => action(name).shortcuts);
  const groups = [
    ["Timeline and preview", "These work after you click the timeline or the preview.", all.filter((n) => action(n).area)],
    ["Everywhere", "", all.filter((n) => !action(n).area)],
  ] as const;
  const mac = navigator.platform.startsWith("Mac");
  const keys = (list: string[]) => list.map((s) => (mac ? s.replace("Ctrl", "Cmd") : s)).join(" or ");
  return (
    <Dialog title="Keyboard shortcuts">
      <div className="shortcuts" tabIndex={0} role="group" aria-label="List of shortcuts">
        {groups.map(([title, hint, names]) => (
          <section key={title}>
            <h3>{title}</h3>
            {hint && <p className="hint">{hint}</p>}
            <dl>{names.map((n) => <div key={n}><dt>{FULL_NAMES[n] ?? action(n).label}</dt><dd>{keys(action(n).shortcuts!)}</dd></div>)}</dl>
          </section>
        ))}
        <p className="hint">Hold Ctrl or Shift and click to select several clips. Hold Alt while dragging to ignore snapping. Esc cancels a drag.</p>
      </div>
      <div className="dialog-buttons"><Done /></div>
    </Dialog>
  );
}
