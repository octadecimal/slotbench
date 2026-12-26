import { useRef } from "react";
import { own } from "mechanaria-studio-editing/core";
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
  const { game, reading } = useReadable(studio.document);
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
      return (
        <Heading
          title={own(game.sounds, target.sound)?.title ?? target.sound}
        />
      );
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

export function Inspector({ studio }: { readonly studio: Studio }) {
  const { selected, pick } = useReadable(studio.selection);
  const panel = useRef<HTMLDivElement>(null);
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
      <SelectedPanel studio={studio} target={selected} />
    </div>
  );
}
