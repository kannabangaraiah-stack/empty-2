import { useId, useState } from "react";
import { action, run, type ActionName } from "./actions";
import { useEditor } from "./store";

/** A button for one named action: an icon, a visible word, and an explanation on hover or keyboard focus. */
export function ToolButton({ name, primary, pressed }: { name: ActionName; primary?: boolean; pressed?: boolean }) {
  const { icon: Icon, label, tip, shortcuts, blocked } = action(name);
  const reason = blocked?.(useEditor()) ?? null;
  const tipId = useId();
  const [at, setAt] = useState<{ x: number; y: number; above: boolean } | null>(null);

  const show = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    const above = r.bottom > window.innerHeight / 2;
    const half = 130;
    const x = Math.min(Math.max(r.left + r.width / 2, half + 8), window.innerWidth - half - 8);
    setAt({ x, y: above ? r.top - 8 : r.bottom + 8, above });
  };
  const hide = () => setAt(null);

  return (
    <>
      <button
        type="button"
        className={"tool" + (primary ? " primary" : "")}
        // aria-disabled (not disabled) so the explanation can still be reached by mouse and keyboard.
        aria-disabled={reason ? true : undefined}
        aria-pressed={pressed}
        aria-describedby={at ? tipId : undefined}
        onClick={() => { hide(); void run(name); }}
        onMouseEnter={(e) => show(e.currentTarget)}
        onMouseLeave={hide}
        onFocus={(e) => e.currentTarget.matches(":focus-visible") && show(e.currentTarget)}
        onBlur={hide}
        onKeyDown={(e) => e.key === "Escape" && hide()}
      >
        <Icon size={16} aria-hidden />
        <span>{label}</span>
      </button>
      {at && (
        <span id={tipId} role="tooltip" className={"tip" + (at.above ? " above" : "")} style={{ left: at.x, top: at.y }}>
          <span>{tip}</span>
          {shortcuts && <span>Shortcut: {shortcuts.join(" or ")}</span>}
          {reason && <span className="tip-later">{reason}</span>}
        </span>
      )}
    </>
  );
}
