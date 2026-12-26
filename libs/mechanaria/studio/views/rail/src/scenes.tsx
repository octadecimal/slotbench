import { Button } from "@slotbench/ui/button";
import { chipClassName } from "@slotbench/ui/chip";
import { own } from "mechanaria-studio-editing/core";
import { marksFor } from "mechanaria-studio-editing/marks";
import { elementKey, railLinks } from "mechanaria-studio-editing/rail-links";
import type { StudioElement } from "mechanaria-studio-editing/scenes";
import type { Target } from "mechanaria-studio-editing/selection";
import type { Studio } from "mechanaria-studio-editing/studio";
import { Icon } from "mechanaria-studio-parts/icon";
import type { IconName } from "mechanaria-studio-parts/icon";
import { useReadable } from "mechanaria-studio-parts/use-readable";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { elementId, RailPanel, RailTree, targetId } from "./rail.tsx";
import type { RailNode } from "./rail.tsx";

const icons: ReadonlyMap<string, IconName> = new Map([
  ["artwork", "el-artwork"],
  ["text", "el-text"],
  ["group", "el-group"],
  ["reels", "el-reels"],
  ["glow", "el-glow"],
  ["frame", "el-frame"],
  ["prop", "el-prop"],
  ["background", "el-background"],
]);

export function Scenes({ studio }: { readonly studio: Studio }) {
  const { selection, preview } = studio;
  const { selected, pick } = useReadable(selection);
  const { game, reading } = useReadable(studio.document);
  const panel = useRef<HTMLDivElement>(null);
  const movingFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    let order = preview.read().onStage;
    return preview.subscribe(() => {
      const next = preview.read().onStage;
      if (
        order.length === next.length &&
        order.every((id, i) => id === next[i])
      )
        return;
      order = next;
      const active = document.activeElement;
      movingFocus.current =
        active instanceof HTMLElement && panel.current?.contains(active)
          ? active
          : null;
    });
  }, [preview]);
  const { onStage, step } = useReadable(preview);
  useLayoutEffect(() => {
    const focused = movingFocus.current;
    movingFocus.current = null;
    if (focused?.isConnected && document.activeElement === document.body) {
      focused.focus({ preventScroll: true });
    }
  }, [onStage]);
  const scenes = useReadable(studio.scenes);
  const controllers = useMemo(() => railLinks(reading.top), [reading.top]);
  const marks = useMemo(
    () =>
      new Map(
        (selected.kind === "module" ? marksFor(selected, reading) : []).map(
          (mark) => [elementKey(mark.element), mark] as const,
        ),
      ),
    [reading, selected],
  );
  const reveal = useMemo(
    () =>
      selected.kind === "module"
        ? [...marks.values()].map(({ element }) => elementId(element))
        : [targetId(selected)],
    [marks, selected],
  );

  const cancelButton = useRef<HTMLButtonElement>(null);
  const recoverFocus = useRef(false);
  const cancelPick = useCallback(() => {
    recoverFocus.current = document.activeElement === cancelButton.current;
    selection.cancelPick();
  }, [selection]);
  useLayoutEffect(() => {
    if (pick || !recoverFocus.current) return;
    recoverFocus.current = false;
    if (document.activeElement !== document.body) return;
    const selected = panel.current?.querySelector<HTMLElement>(
      '[role="treeitem"][aria-selected="true"]',
    );
    const tabStop = panel.current?.querySelector<HTMLElement>(
      '[role="treeitem"][tabindex="0"]',
    );
    (selected ?? tabStop)?.focus({ preventScroll: true });
  }, [pick]);

  useEffect(() => {
    if (!pick) return;
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing)
        return;
      const target = event.target;
      if (
        target instanceof Element &&
        (target.closest(
          'input, textarea, select, [contenteditable]:not([contenteditable="false"]), dialog, [role=dialog], [role=alertdialog], [role=menu], [role=listbox], [role=combobox], [popover]',
        ) ||
          document.querySelector(
            ':popover-open, dialog[open], [aria-expanded="true"][aria-haspopup]:not([aria-haspopup="false"]), [role=combobox][aria-expanded="true"]',
          ))
      )
        return;
      cancelPick();
      event.preventDefault();
    };
    window.addEventListener("keydown", cancel);
    return () => window.removeEventListener("keydown", cancel);
  }, [cancelPick, pick]);

  const picking = Boolean(pick);
  const nodes = useMemo(() => {
    function elementRow(scene: string, element: StudioElement): RailNode {
      const target: Target = { kind: "element", scene, element: element.id };
      const key = elementKey(target);
      const mark = marks.get(key);
      const links = controllers.get(key);
      return {
        id: elementId(target),
        target,
        label: element.name,
        source: "scene",
        icon: icons.get(element.kind) ?? "el-artwork",
        picking,
        ...(mark
          ? {
              linked: mark.look === "chosen" ? "override" : "name",
              ...(mark.label
                ? { tag: mark.label + (mark.look === "chosen" ? " ↷" : "") }
                : { countIcon: "link", countLabel: "Part found by name" }),
            }
          : links && {
              countIcon: "link",
              count: links.length,
              countLabel:
                "Controlled by " +
                links
                  .map(({ title, part }) => title + " (" + part + ")")
                  .join(", "),
            }),
        children: element.children.map((child) => elementRow(scene, child)),
      };
    }

    const sceneIds = Object.keys(game.scenes);
    const on = onStage.filter((id) => Object.hasOwn(game.scenes, id));
    const off = sceneIds.filter((id) => !on.includes(id));
    return [...on, ...off].map((scene, index): RailNode => {
      const target: Target = { kind: "scene", scene };
      const sounds = own(game.scenes, scene)?.plays ?? [];
      return {
        id: targetId(target),
        target,
        icon: "scene",
        source: "scene",
        label: scene,
        emphasized: true,
        ...(sounds.length > 0 && {
          badge: (
            <span
              className="ui-studio-rail-sounds"
              title={
                "Plays while on stage: " +
                sounds
                  .map((sound) => game.sounds[sound]?.title ?? sound)
                  .join(", ")
              }
            >
              <Icon name="sound" />
              <span aria-hidden="true">{sounds.length}</span>
              <span className="ui-sr-only">
                {sounds.length} {sounds.length === 1 ? "sound" : "sounds"}
              </span>
            </span>
          ),
        }),
        dimmed: index >= on.length,
        open: scene === game.stage[0],
        ...(index < on.length && {
          trailing: (
            <span className="ui-tree-kind">
              {index === 0
                ? "front"
                : index === on.length - 1
                  ? "back"
                  : index + 1}
            </span>
          ),
        }),
        children:
          own(scenes, scene)?.elements.map((element) =>
            elementRow(scene, element),
          ) ?? [],
      };
    });
  }, [controllers, game, marks, onStage, picking, scenes]);
  const revisions = [
    ...new Set(Object.values(game.scenes).map(({ revision }) => revision)),
  ];
  return (
    <RailPanel
      title="Scenes"
      description="How it looks. Read-only here for now."
      badge={
        revisions.length > 0 && (
          <span
            className={chipClassName({ className: "ui-studio-rail-revision" })}
          >
            Scenaria ·{" "}
            {revisions.length === 1
              ? "rev " + revisions[0]
              : revisions.length + " revisions"}
          </span>
        )
      }
    >
      <span className="ui-sr-only" role="status">
        {pick
          ? "Pick the element for " + pick.title + "."
          : "No element pick is active."}
      </span>
      {pick && (
        <div className="ui-studio-rail-pick">
          <Icon name="target" />
          <span aria-hidden="true">
            Pick the element for <b>{pick.title}</b>.
          </span>
          <Button ref={cancelButton} size="small" onClick={cancelPick}>
            Cancel
          </Button>
        </div>
      )}
      <div ref={panel} className="ui-studio-rail-scroll ui-scroll-thin">
        <div className="ui-studio-rail-section">
          <span className="ui-eyebrow">On stage now</span>
          <span>front to back · step {step}</span>
        </div>
        <RailTree
          label="Scene graph"
          nodes={nodes}
          selected={selected}
          selection={selection}
          reveal={reveal}
          className="ui-studio-rail-scenes"
        />
      </div>
    </RailPanel>
  );
}
