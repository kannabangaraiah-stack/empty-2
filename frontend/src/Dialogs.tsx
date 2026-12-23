import { Check, FilePlus2, FolderOpen, X, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { action, run, type ActionName } from "./actions";
import { api, type ProjectSummary } from "./api";
import { MAX_NAME } from "./project";
import { getState, set, useEditor } from "./store";
import { PlainButton } from "./ToolButton";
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
    const el = ref.current!;
    if (!el.open) el.showModal();
    return () => {
      el.close();
      // The button that opened this may be gone by now, such as the one on the "Start here" card.
      const back = before && before !== document.body && before.isConnected ? before : document.querySelector<HTMLElement>(".topbar button");
      back?.focus();
    };
  }, []);
  return (
    <dialog ref={ref} aria-labelledby="dialog-title" aria-describedby={describedBy} onCancel={(e) => { e.preventDefault(); close(); }}
      // Browsers let a second Esc skip onCancel, so Esc is handled here as well.
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); close(); } }}>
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
