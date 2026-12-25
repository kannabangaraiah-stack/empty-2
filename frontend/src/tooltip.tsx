import { createPortal } from "react-dom";
import { local, uiScale } from "./scale";
import { useId, useState, type FocusEvent, type MouseEvent, type ReactNode } from "react";

// Only one explanation shows at a time, and any key press hides it.
let hideCurrent: (() => void) | null = null;
let lastKeyWasTab = false;
window.addEventListener("keydown", (e) => { lastKeyWasTab = e.key === "Tab"; hideCurrent?.(); }, true);
window.addEventListener("pointerdown", () => { lastKeyWasTab = false; hideCurrent?.(); }, true);

/** An explanation that appears on hover, or when a button is reached with Tab. */
export function useTooltip(content: ReactNode) {
  const id = useId();
  const [at, setAt] = useState<{ x: number; y: number; above: boolean } | null>(null);
  const hide = () => { setAt(null); if (hideCurrent === hide) hideCurrent = null; };
  const show = (e: MouseEvent<HTMLElement> | FocusEvent<HTMLElement>) => {
    const r = local(e.currentTarget.getBoundingClientRect());
    const above = r.bottom > window.innerHeight / uiScale() / 2;
    const half = 130;
    hideCurrent?.();
    hideCurrent = () => setAt(null);
    setAt({
      x: Math.min(Math.max(r.left + r.width / 2, half + 8), window.innerWidth / uiScale() - half - 8),
      y: above ? r.top - 8 : r.bottom + 8,
      above,
    });
  };
  return {
    props: {
      "aria-describedby": at ? id : undefined,
      onMouseEnter: show,
      onMouseLeave: hide,
      // Not when a closing dialog hands focus back, because nobody asked for an explanation then.
      onFocus: (e: FocusEvent<HTMLElement>) => { if (lastKeyWasTab) show(e); },
      onBlur: hide,
    },
    // Drawn on top of everything: at the top of the page, or inside the open dialog, which covers the page.
    tip: at && createPortal(
      <span id={id} role="tooltip" className={"tip" + (at.above ? " above" : "")} style={{ left: at.x, top: at.y }}>{content}</span>,
      document.querySelector("dialog[open]") ?? document.querySelector(".topbar")!,
    ),
  };
}
