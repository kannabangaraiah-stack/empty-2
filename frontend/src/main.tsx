import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { onShortcut } from "./actions";
import { App } from "./App";
import { reopenAfterRefresh } from "./store";
import "./styles.css";

// Before drawing anything, so that not even the first key press is missed.
window.addEventListener("keydown", onShortcut);
void reopenAfterRefresh();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
