import { useEffect, useRef, type RefObject } from "react";
import type { Target } from "mechanaria-studio-editing/selection";
import type { Studio } from "mechanaria-studio-editing/studio";
import { nodeAt } from "mechanaria-studio-editing/reading";
import { PickingBanner } from "mechanaria-studio-parts/inspector";
import { useReadable } from "mechanaria-studio-parts/use-readable";
import { BlockPanel } from "./block.tsx";
import { ElementPanel } from "./element.tsx";
import { GamePanel } from "./game.tsx";
import { GroupPanel } from "./group.tsx";
import { MathPanel } from "./math.tsx";
import { ModulePanel } from "./module.tsx";
import { OrchestrationPanel } from "./orchestration.tsx";
import { Heading } from "./panel.tsx";
import { ScenePanel } from "./scene.tsx";
import { ScenesPanel } from "./scenes.tsx";
import { SoundPanel } from "./sound.tsx";
import { SystemPanel } from "./system.tsx";

export function opensInspector(target: Target): boolean {
  return [
    "game",
    "module",
    "element",
    "scene",
    "system",
    "math",
    "scenes",
    "sound",
    "orchestration",
    "block",
  ].includes(target.kind);
}

function SelectedPanel({
  studio,
  target,
}: {
  readonly studio: Studio;
  readonly target: Target;
}) {
  const { reading } = useReadable(studio.document);
  switch (target.kind) {
    case "module": {
      const node = nodeAt(reading.top, target.path);
      if (!node) return <Heading title={target.path} />;
      return node.kind === "group" ? (
        <GroupPanel key={node.path} studio={studio} node={node} />
      ) : (
        <ModulePanel key={node.path} studio={studio} node={node} />
      );
    }
    case "element":
      return <ElementPanel studio={studio} target={target} />;
    case "game":
      return <GamePanel studio={studio} />;
    case "scene":
      return <ScenePanel studio={studio} scene={target.scene} />;
    case "system":
      return <SystemPanel studio={studio} name={target.name} />;
    case "sound":
      return <SoundPanel studio={studio} id={target.sound} />;
    case "orchestration":
      return <OrchestrationPanel studio={studio} at={target.at} />;
    case "block":
      return <BlockPanel studio={studio} at={target.at} />;
    case "math":
      return <MathPanel studio={studio} />;
    case "scenes":
      return <ScenesPanel studio={studio} />;
    case "mode-map":
      return <Heading title="Mode map" />;
  }
}

/**
 * A focused control of the inspector can go away: another panel opens, or a change of the
 * game removes it. The focus then stays with the panel. It is noted when it moves, because
 * a control that goes says nothing. A press or a focus elsewhere lets go of it.
 */
function useKeptFocus(panel: RefObject<HTMLDivElement | null>): void {
  useEffect(() => {
    const inspector = panel.current;
    if (!inspector) return;
    const page = inspector.ownerDocument;
    let held: Node | null = null;
    const follow = ({ target }: Event) => {
      held =
        target instanceof Node && inspector.contains(target) ? target : null;
    };
    const letGo = ({ target }: Event) => {
      if (!(target instanceof Node && inspector.contains(target))) held = null;
    };
    page.addEventListener("focusin", follow);
    page.addEventListener("pointerdown", letGo, true);
    const changes = new MutationObserver(() => {
      if (!held || held.isConnected) return;
      held = null;
      const active = page.activeElement;
      if (!active || active === page.body) {
        inspector.focus({ preventScroll: true });
      }
    });
    changes.observe(inspector, { childList: true, subtree: true });
    return () => {
      page.removeEventListener("focusin", follow);
      page.removeEventListener("pointerdown", letGo, true);
      changes.disconnect();
    };
  }, [panel]);
}

export function Inspector({ studio }: { readonly studio: Studio }) {
  const { selected, pick } = useReadable(studio.selection);
  const panel = useRef<HTMLDivElement>(null);
  useKeptFocus(panel);
  const cancel = () => {
    const origin = panel.current?.querySelector<HTMLButtonElement>(
      "[data-inspector-pick]",
    );
    const fold = origin?.closest("[hidden]")
      ? origin
          .closest("section")
          ?.querySelector<HTMLButtonElement>(".ui-editor-fold")
      : undefined;
    (fold ?? origin ?? panel.current)?.focus();
    studio.selection.cancelPick();
  };
  return (
    <div
      ref={panel}
      tabIndex={-1}
      className="studio-inspector-panel"
      onKeyDown={(event) => {
        if (pick && event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          cancel();
        }
      }}
    >
      {pick && (
        <PickingBanner onCancel={cancel}>
          Pick the element for <b>{pick.title}</b>.
        </PickingBanner>
      )}
      {/* Each target gets its own controls, so that none turns into another's. */}
      <SelectedPanel
        key={JSON.stringify(selected)}
        studio={studio}
        target={selected}
      />
    </div>
  );
}
