import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./styles/tokens.css";
import "./styles/shell.css";
import "./styles/components.css";

// Async failures outside React's render tree. Logged as console errors, which the desktop shell writes to its log file.
window.addEventListener("unhandledrejection", (e) => console.error("[ui] unhandled rejection", e.reason));
window.addEventListener("error", (e) => console.error("[ui] uncaught error", e.error ?? e.message));

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
