import type { LucideIcon } from "lucide-react";
import { action, run, type ActionName } from "./actions";
import { useEditor } from "./store";
import { useTooltip } from "./tooltip";

/** Every button: an icon, a visible word, and an explanation. */
export function PlainButton({ icon: Icon, label, tip, shortcut, reason, primary, pressed, aria, onClick }: {
  icon: LucideIcon; label: string; tip: string; shortcut?: string; reason?: string | null; primary?: boolean; pressed?: boolean;
  /** What a screen reader says, when the visible word alone is not clear, such as "Mute Voice 1". It must contain the word. */
  aria?: string;
  /** Left out for a form's main button, which submits the form. */
  onClick?: () => void;
}) {
  const tooltip = useTooltip(
    <>
      <span>{tip}</span>
      {shortcut && <span>Shortcut: {shortcut}</span>}
      {reason && <span className="tip-later">{reason}</span>}
    </>,
  );
  return (
    <>
      <button
        type={onClick ? "button" : "submit"}
        className={"tool" + (primary ? " primary" : "")}
        // aria-disabled (not disabled) so the explanation can still be reached by mouse and keyboard.
        aria-disabled={reason ? true : undefined}
        aria-pressed={pressed}
        aria-label={aria}
        // Clicking a button leaves keyboard focus where it was, so timeline shortcuts keep working.
        onMouseDown={(e) => { if (document.activeElement?.closest(".timeline, .preview")) e.preventDefault(); }}
        onClick={onClick}
        {...tooltip.props}
      >
        <Icon size={16} aria-hidden />
        <span>{label}</span>
      </button>
      {tooltip.tip}
    </>
  );
}

/** A button for one named action from actions.ts. */
export function ToolButton({ name, input, ...look }: {
  name: ActionName; input?: unknown; primary?: boolean; pressed?: boolean; label?: string; icon?: LucideIcon; aria?: string;
}) {
  const { icon, label, tip, shortcuts, blocked } = action(name);
  const reason = blocked?.(useEditor());
  return <PlainButton {...{ icon, label, tip, reason }} {...look} shortcut={shortcuts?.join(" or ")} onClick={() => void run(name, input)} />;
}
