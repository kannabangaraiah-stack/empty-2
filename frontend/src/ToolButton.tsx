import type { LucideIcon } from "lucide-react";
import { action, run, type ActionName } from "./actions";
import { useEditor } from "./store";
import { useTooltip } from "./tooltip";

/** Every button: an icon, a visible word, and an explanation. */
export function PlainButton({ icon: Icon, label, tip, shortcut, reason, primary, pressed, onClick }: {
  icon: LucideIcon; label: string; tip: string; shortcut?: string; reason?: string | null; primary?: boolean; pressed?: boolean;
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
export function ToolButton({ name, ...look }: { name: ActionName; primary?: boolean; pressed?: boolean }) {
  const { icon, label, tip, shortcuts, blocked } = action(name);
  const reason = blocked?.(useEditor());
  return <PlainButton {...{ icon, label, tip, reason }} {...look} shortcut={shortcuts?.join(" or ")} onClick={() => void run(name)} />;
}
