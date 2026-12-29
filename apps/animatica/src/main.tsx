import "@fontsource-variable/inter/index.css";
import { createRoot } from "react-dom/client";
import "@slotbench/ui/base.css";
import "@slotbench/ui/styles.css";
import "./theme/rose-calm.css";
import "./frame.css";
import { BenchPage } from "./bench.tsx";
import { App } from "./frame.tsx";

const root = document.getElementById("root");
if (!root) throw new Error("Animatica's root element is missing");

const isBench =
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).has("bench");

createRoot(root).render(isBench ? <BenchPage /> : <App />);
