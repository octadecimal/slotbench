import { createRoot } from "react-dom/client";
import { Landscape } from "../../src/showcase/landscape";
import "../../src/styles.css";

createRoot(document.getElementById("root")!).render(
  <main className="studio-container">
    <section className="landscape-frame welcome-frame" aria-label="Mountains">
      <Landscape variant="mountains" animated />
    </section>
    <section className="landscape-frame workspace-frame" aria-label="C2">
      <Landscape variant="c2" />
    </section>
    <section className="landscape-frame workspace-frame" aria-label="Skyline">
      <Landscape variant="skyline" />
    </section>
    <section className="landscape-frame workspace-frame" aria-label="Particles">
      <Landscape variant="particles" />
    </section>
  </main>,
);
