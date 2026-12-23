import { Check, FilePlus2, FolderOpen, X, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { run } from "./actions";
import { api, type ProjectSummary } from "./api";
import { MAX_NAME } from "./project";
import { createProject, openProject, set, settleConflict, useEditor } from "./store";

const close = () => set({ dialog: null });

export function Dialogs() {
  const { dialog, project } = useEditor();
  if (dialog === "new")
    return <NameDialog title="New project" label="Project name" button="Create project" icon={FilePlus2} start="" submit={createProject} />;
  if (dialog === "rename")
    return (
      <NameDialog
        title="Rename project" label="New name" button="Rename" icon={Check} start={project?.name ?? ""}
        submit={async (name) => { run("project.rename", name); close(); }}
      />
    );
  if (dialog === "open") return <OpenDialog />;
  if (dialog === "conflict") return <ConflictDialog />;
  return null;
}

/** The browser's own dialog element keeps keyboard focus inside, closes with Esc, and gives focus back afterwards. */
function Dialog({ title, children }: { title: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const el = ref.current!;
    if (!el.open) el.showModal();
    return () => { el.close(); before?.focus(); };
  }, []);
  return (
    <dialog ref={ref} aria-labelledby="dialog-title" onCancel={(e) => { e.preventDefault(); close(); }}>
      <h2 id="dialog-title">{title}</h2>
      {children}
    </dialog>
  );
}

/** Runs something that can fail, and keeps the reason to show inside the dialog. */
function useAttempt() {
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const attempt = async (work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try { await work(); } catch (error) { setProblem((error as Error).message); } finally { setBusy(false); }
  };
  return { problem, attempt };
}

const Problem = ({ text }: { text: string | null }) => <p role="alert" className="problem">{text}</p>;

function DialogButton({ icon: Icon, label, tip, primary, onClick }: {
  icon: LucideIcon; label: string; tip: string; primary?: boolean; onClick?: () => void;
}) {
  return (
    <button type={onClick ? "button" : "submit"} className={"tool" + (primary ? " primary" : "")} title={tip} onClick={onClick}>
      <Icon size={16} aria-hidden /><span>{label}</span>
    </button>
  );
}
const Cancel = () => <DialogButton icon={X} label="Cancel" tip="Close without changing anything. Shortcut: Esc" onClick={close} />;

function NameDialog({ title, label, button, icon, start, submit }: {
  title: string; label: string; button: string; icon: LucideIcon; start: string; submit: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState(start);
  const { problem, attempt } = useAttempt();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.select(), []);
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void attempt(async () => {
      if (!name.trim()) throw new Error("Please type a name for the project.");
      await submit(name);
    });
  };
  return (
    <Dialog title={title}>
      <form onSubmit={onSubmit} noValidate>
        <label htmlFor="project-name">{label}</label>
        <input id="project-name" ref={input} autoFocus autoComplete="off" maxLength={MAX_NAME} placeholder="For example: Friday reel"
          value={name} onChange={(e) => setName(e.target.value)} />
        <Problem text={problem} />
        <div className="dialog-buttons">
          <Cancel />
          <DialogButton primary icon={icon} label={button} tip={`${button}. Shortcut: Enter`} />
        </div>
      </form>
    </Dialog>
  );
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

function OpenDialog() {
  const { folder: current } = useEditor();
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [location, setLocation] = useState("");
  const { problem, attempt } = useAttempt();
  useEffect(() => {
    void attempt(async () => {
      setProjects(await api.list());
      setLocation((await api.health()).projectsFolder);
    });
  }, []);
  return (
    <Dialog title="Open a project">
      {projects?.length === 0 && <p>You have no projects yet. Press Esc, then click New to make one.</p>}
      {projects && projects.length > 0 && (
        <ul className="project-list">
          {projects.map((p) => (
            <li key={p.folder}>
              <button type="button" className="tool" title={`Open ${p.name}`} aria-disabled={p.problem ? true : undefined}
                onClick={() => !p.problem && void attempt(() => openProject(p.folder))}>
                <FolderOpen size={16} aria-hidden />
                <span className="project-item">
                  <span>{p.name}{p.folder === current && " (open now)"}</span>
                  <span className="hint">{p.problem ?? `Saved ${when(p.savedAt)}`}{p.folder !== p.name && `, folder "${p.folder}"`}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {location && <p className="hint">Projects are kept in: {location}</p>}
      <Problem text={problem} />
      <div className="dialog-buttons"><Cancel /></div>
    </Dialog>
  );
}

function ConflictDialog() {
  const { problem, attempt } = useAttempt();
  return (
    <Dialog title="This project was changed in another window">
      <p>Two windows have different versions. Which one do you want to keep?</p>
      <Problem text={problem} />
      <div className="dialog-buttons">
        <DialogButton icon={X} label="Decide later" tip="Close this question. This window's version stays unsaved. Shortcut: Esc" onClick={close} />
        <DialogButton icon={FolderOpen} label="Use the other version" tip="Drop this window's changes and show the other version"
          onClick={() => void attempt(() => settleConflict("other"))} />
        <DialogButton primary icon={Check} label="Keep this window's version" tip="Save this window's version over the other one"
          onClick={() => void attempt(() => settleConflict("mine"))} />
      </div>
    </Dialog>
  );
}
