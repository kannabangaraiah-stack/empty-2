import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { api } from "./api";
import { onShortcut } from "./actions";
import { App } from "./App";
import { player } from "./player/player";
import { getState, onChange, reopenAfterRefresh, set } from "./store";
import "./styles.css";

// Before drawing anything, so that not even the first key press is missed.
window.addEventListener("keydown", onShortcut);
onChange(() => player.setProject(getState().project, getState().folder));
void api.settings().then((settings) => set({ settings }), () => {});
void reopenAfterRefresh();
Object.assign(window, { myEditorPlayer: player }); // The automatic tests watch playback through this.

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
