import "@fontsource-variable/inter/index.css";
import { createRoot } from "react-dom/client";
import "@slotbench/ui/base.css";
import "@slotbench/ui/styles.css";
import "./theme/rose-calm.css";
import "./frame.css";
import { Frame } from "./frame.tsx";

const root = document.getElementById("root");
if (!root) throw new Error("Animatica's root element is missing");

createRoot(root).render(<Frame />);
