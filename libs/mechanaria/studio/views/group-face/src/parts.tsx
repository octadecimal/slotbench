import { Button } from "@slotbench/ui/button";
import type { ModuleNode } from "mechanaria-studio-editing/document";
import type { Target } from "mechanaria-studio-editing/selection";
import type { Studio } from "mechanaria-studio-editing/studio";
import { Icon } from "mechanaria-studio-parts/icon";
import { useReadable } from "mechanaria-studio-parts/use-readable";

/** Keeps a reader from running two texts together that the layout holds apart. */
export function Separator() {
  return <span className="ui-sr-only">, </span>;
}

/** A module's or group's name, which selects it. */
export function NodeName({
  studio,
  node,
}: {
  readonly studio: Studio;
  readonly node: ModuleNode;
}) {
  const { selected } = useReadable(studio.selection);
  const current = selected.kind === "module" && selected.path === node.path;
  return (
    <button
      type="button"
      className="ui-group-face-name"
      aria-current={current || undefined}
      title={node.title}
      onClick={() =>
        studio.selection.select({ kind: "module", path: node.path })
      }
    >
      {node.title}
    </button>
  );
}

export function OpenGroup({
  node,
  go,
}: {
  readonly node: ModuleNode;
  readonly go: (target: Target) => void;
}) {
  return (
    <Button
      size="small"
      variant="secondary"
      aria-label={`Open ${node.title}`}
      onClick={() => go({ kind: "module", path: node.path })}
    >
      {node.library && <Icon name="lock" />}
      Open
    </Button>
  );
}
