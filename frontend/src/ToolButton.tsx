import type { LucideIcon } from "lucide-react";
import { useId, useState } from "react";

interface Props {
  icon: LucideIcon;
  label: string;
  tip: string;
  shortcut?: string;
  /** Set this while the feature is not built. The button is greyed out and says why. */
  notYet?: string;
  pressed?: boolean;
  primary?: boolean;
  onClick?: () => void;
}

/** Every button in the app: an icon, a visible word, and an explanation on hover or keyboard focus. */
export function ToolButton({ icon: Icon, label, tip, shortcut, notYet, pressed, primary, onClick }: Props) {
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
        aria-disabled={notYet ? true : undefined}
        aria-pressed={pressed}
        aria-describedby={at ? tipId : undefined}
        onClick={notYet ? undefined : onClick}
        onMouseEnter={(e) => show(e.currentTarget)}
        onMouseLeave={hide}
        onFocus={(e) => show(e.currentTarget)}
        onBlur={hide}
        onKeyDown={(e) => e.key === "Escape" && hide()}
      >
        <Icon size={16} aria-hidden />
        <span>{label}</span>
      </button>
      {at && (
        <span id={tipId} role="tooltip" className={"tip" + (at.above ? " above" : "")} style={{ left: at.x, top: at.y }}>
          <span>{tip}</span>
          {shortcut && <span>Shortcut: {shortcut}</span>}
          {notYet && <span className="tip-later">{notYet}</span>}
        </span>
      )}
    </>
  );
}
