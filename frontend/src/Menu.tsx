import { useEffect, useRef, type KeyboardEvent, type MouseEvent } from "react";
import { action, run } from "./actions";
import { local, uiScale } from "./scale";
import { getState, set, useEditor, type MenuItem } from "./store";

/** Opens a menu at the mouse, or under the focused item when the keyboard's menu key was used. */
export function openMenu(e: MouseEvent<HTMLElement>, title: string, items: MenuItem[]) {
  e.preventDefault();
  e.stopPropagation();
  const box = local(e.currentTarget.getBoundingClientRect());
  const byKeyboard = e.button !== 2;
  set({ menu: { title, items, x: byKeyboard ? box.left + 8 : e.clientX / uiScale(), y: byKeyboard ? box.bottom : e.clientY / uiScale() } });
}

/** A right-click menu. It holds only actions that also have a button. */
export function Menu() {
  const { menu } = useEditor();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const before = document.activeElement as HTMLElement | null;
    const el = ref.current!;
    const box = local(el.getBoundingClientRect());
    // Keep the whole menu on the screen.
    el.style.left = `${Math.max(4, Math.min(menu.x, window.innerWidth / uiScale() - box.width - 4))}px`;
    el.style.top = `${Math.max(4, Math.min(menu.y, window.innerHeight / uiScale() - box.height - 4))}px`;
    el.querySelector("button")?.focus();
    const outside = (e: Event) => { if (!el.contains(e.target as Node)) set({ menu: null }); };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("blur", outside);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("blur", outside);
      if (el.contains(document.activeElement) || document.activeElement === document.body)
        (before?.isConnected ? before : document.querySelector<HTMLElement>(".tracks"))?.focus({ preventScroll: true });
    };
  }, [menu]);
  if (!menu) return null;

  const onKey = (e: KeyboardEvent) => {
    const buttons = [...ref.current!.querySelectorAll("button")];
    const now = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const to = { ArrowDown: now + 1, ArrowUp: now - 1, Home: 0, End: -1 }[e.key];
    if (to !== undefined) { e.preventDefault(); buttons.at(to % buttons.length)?.focus(); }
    if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); e.stopPropagation(); set({ menu: null }); }
  };
  return (
    <div ref={ref} role="menu" aria-label={menu.title} className="menu" onKeyDown={onKey} onContextMenu={(e) => e.preventDefault()}>
      {menu.items.map(({ name, input }) => {
        const { icon: Icon, label, labelNow, shortcuts, blocked } = action(name);
        const reason = blocked?.(getState());
        return (
          <button key={name} type="button" role="menuitem" aria-disabled={reason ? true : undefined} title={reason ?? undefined}
            onClick={() => { set({ menu: null }); void run(name, input); }}>
            <Icon size={16} aria-hidden /> <span>{labelNow?.(getState()) ?? label}</span> <kbd>{shortcuts?.[0]}</kbd>
          </button>
        );
      })}
    </div>
  );
}
