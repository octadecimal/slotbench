import { Button, IconButton } from "@slotbench/ui/button";
import { FieldError } from "@slotbench/ui/field-error";
import { Dot } from "@slotbench/ui/chip";
import { useId, useState } from "react";
import type { ComponentPropsWithRef, ReactNode } from "react";
import { Icon } from "../icon/index.ts";
import type { IconName } from "../icon/index.ts";

export function Section({
  title,
  fold,
  aside,
  beforeFold,
  open: controlledOpen,
  onOpenChange,
  foldedNote,
  children,
  className,
  ...props
}: Omit<
  ComponentPropsWithRef<"section">,
  "children" | "title" | "aria-label" | "aria-labelledby"
> & {
  readonly title: ReactNode;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly foldedNote?: ReactNode;
  readonly fold?: "open" | "closed";
  readonly aside?: ReactNode;
  readonly beforeFold?: {
    readonly content: ReactNode;
    readonly foldTitle: ReactNode;
    readonly foldAside?: ReactNode;
  };
  readonly children: ReactNode;
}) {
  const id = useId();
  const [localOpen, setOpen] = useState(fold !== "closed");
  const open = controlledOpen ?? localOpen;
  const foldable = fold !== undefined || controlledOpen !== undefined;
  const foldButton = (label: ReactNode, headingId?: string) => (
    <button
      id={headingId}
      type="button"
      className="ui-editor-fold"
      aria-expanded={open}
      aria-controls={id}
      onClick={() => {
        if (controlledOpen === undefined) setOpen(!open);
        onOpenChange?.(!open);
      }}
    >
      <Icon name={open ? "chevD" : "chevR"} />
      {label}
    </button>
  );
  return (
    <section
      aria-labelledby={id + "-heading"}
      {...props}
      className={["ui-editor-section", className].filter(Boolean).join(" ")}
    >
      <div className="ui-editor-section-heading">
        {foldable && !beforeFold ? (
          foldButton(title, id + "-heading")
        ) : (
          <span id={id + "-heading"}>{title}</span>
        )}
        {aside}
      </div>
      {beforeFold?.content}
      {foldable && beforeFold && (
        <div className="ui-editor-section-heading ui-editor-subheading">
          {foldButton(beforeFold.foldTitle)}
          {beforeFold.foldAside}
        </div>
      )}
      <div id={id} hidden={foldable && !open}>
        {children}
      </div>
      {foldable && !open && foldedNote}
    </section>
  );
}

export function PropertyRow({
  label,
  htmlFor,
  unit,
  changed,
  onRevert,
  error,
  children,
  className,
  ...props
}: Omit<ComponentPropsWithRef<"div">, "children"> & {
  readonly label: string;
  readonly htmlFor?: string;
  readonly unit?: string;
  readonly changed?: boolean;
  readonly error?: string;
  readonly onRevert?: () => void;
  readonly children: ReactNode;
}) {
  const Label = htmlFor ? "label" : "span";
  return (
    <div
      {...props}
      className={["ui-property-row", className].filter(Boolean).join(" ")}
    >
      <Label className="ui-property-label" htmlFor={htmlFor}>
        {changed && (
          <span
            className="ui-property-changed"
            role="img"
            aria-label="Changed"
            title="Changed"
          />
        )}
        {label}
      </Label>
      <div className="ui-property-control">
        {children}
        {unit && <span className="ui-property-unit">{unit}</span>}
        {changed && onRevert && (
          <IconButton
            size="small"
            type="button"
            label={`Revert ${label}`}
            title={`Revert ${label}`}
            onClick={onRevert}
          >
            <Icon name="reset" />
          </IconButton>
        )}
      </div>
      <FieldError
        className="ui-property-error"
        id={htmlFor ? htmlFor + "-error" : undefined}
      >
        {error}
      </FieldError>
    </div>
  );
}

export function KeyValueRow({
  label,
  children,
  className,
  ...props
}: Omit<ComponentPropsWithRef<"div">, "children"> & {
  readonly label: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div
      {...props}
      className={["ui-key-value-row", className].filter(Boolean).join(" ")}
    >
      <span>{label}</span>
      <span>{children}</span>
    </div>
  );
}

type ReferenceButtonProps = ComponentPropsWithRef<"button"> & {
  readonly icon?: IconName;
  readonly missing?: boolean;
  readonly source?: "scene" | undefined;
};

export function ReferenceButton({
  icon = "link",
  missing = false,
  source,
  children,
  className,
  ...props
}: ReferenceButtonProps) {
  return (
    <button
      type="button"
      {...props}
      className={["ui-reference-button", className].filter(Boolean).join(" ")}
      data-missing={missing}
    >
      {source === "scene" && !missing ? (
        <SceneDot />
      ) : (
        <Icon name={missing ? "warn" : icon} />
      )}
      <span>{children}</span>
    </button>
  );
}

export function ReferenceRow({
  label,
  children,
  actions,
  changed,
  title,
  className,
  ...props
}: Omit<ComponentPropsWithRef<"div">, "children"> & {
  readonly label: string;
  readonly children: ReactNode;
  readonly actions?: ReactNode;
  readonly changed?: boolean;
}) {
  return (
    <div
      title={title}
      {...props}
      className={["ui-reference-row", className].filter(Boolean).join(" ")}
      data-changed={changed}
    >
      <span className="ui-reference-key" title={label}>
        {label}
      </span>
      <span className="ui-reference-value" title={title}>
        {children}
      </span>
      <span className="ui-reference-actions">{actions}</span>
    </div>
  );
}

const faceIcons = {
  trigger: "bolt",
  event: "wave",
  read: "search",
  module: "module",
} as const;

export function FaceRow({
  kind,
  name,
  children,
  className,
  ...props
}: Omit<ComponentPropsWithRef<"div">, "children"> & {
  readonly kind: keyof typeof faceIcons;
  readonly name: string;
  readonly children: ReactNode;
}) {
  return (
    <div
      {...props}
      className={["ui-face-row", className].filter(Boolean).join(" ")}
    >
      <Icon name={faceIcons[kind]} />
      <code>{name}</code>
      <span>{children}</span>
    </div>
  );
}

const checkIcons = {
  ok: "check",
  warning: "warn",
  error: "error",
  skipped: "dash",
} as const;
export type CheckStatus = keyof typeof checkIcons;

export function CheckMark({
  status,
  className,
  ...props
}: Omit<ComponentPropsWithRef<"span">, "children"> & {
  readonly status: CheckStatus;
}) {
  return (
    <span
      role="img"
      aria-label={status}
      {...props}
      className={["ui-check-mark", className].filter(Boolean).join(" ")}
      data-status={status}
    >
      <Icon name={checkIcons[status]} />
    </span>
  );
}

export function CheckRow({
  status,
  title,
  children,
  actions,
  hideMark = false,
  className,
  ...props
}: Omit<ComponentPropsWithRef<"div">, "children" | "title"> & {
  /** The title says all that the mark does, so it is not read out. */
  readonly hideMark?: boolean;
  readonly status: CheckStatus;
  readonly title?: string;
  readonly children: ReactNode;
  readonly actions?: ReactNode;
}) {
  return (
    <div
      {...props}
      className={["ui-check-row", className].filter(Boolean).join(" ")}
    >
      <CheckMark status={status} {...(hideMark && { "aria-hidden": true })} />
      <div>
        {title && <strong>{title}</strong>}
        {children}
        {actions && <div className="ui-check-actions">{actions}</div>}
      </div>
    </div>
  );
}

export function Note({
  boxed,
  className,
  ...props
}: ComponentPropsWithRef<"div"> & { readonly boxed?: boolean }) {
  return (
    <div
      {...props}
      className={["ui-editor-note", className].filter(Boolean).join(" ")}
      data-boxed={boxed}
    />
  );
}

export function Banner({
  children,
  className,
  icon = "lock",
  ...props
}: ComponentPropsWithRef<"div"> & { readonly icon?: IconName }) {
  return (
    <div
      {...props}
      className={["ui-editor-banner", className].filter(Boolean).join(" ")}
    >
      <Icon name={icon} />
      <span>{children}</span>
    </div>
  );
}

export function PickingBanner({
  children,
  onCancel,
  className,
  ...props
}: Omit<ComponentPropsWithRef<"div">, "children"> & {
  readonly children: ReactNode;
  readonly onCancel: () => void;
}) {
  return (
    <div
      {...props}
      className={["ui-picking-banner", className].filter(Boolean).join(" ")}
    >
      <Icon name="target" />
      <span role="status">{children}</span>
      <Button type="button" size="small" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}

export function OrchestrationButton({
  children,
  className,
  ...props
}: ComponentPropsWithRef<"button">) {
  return (
    <Button
      type="button"
      size="small"
      variant="secondary"
      {...props}
      className={["ui-orchestration-button", className]
        .filter(Boolean)
        .join(" ")}
    >
      <Icon name="orch" />
      <span>{children}</span>
    </Button>
  );
}

export function Subheading({
  className,
  ...props
}: ComponentPropsWithRef<"div">) {
  return (
    <div
      {...props}
      className={[
        "ui-editor-section-heading",
        "ui-editor-subheading",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    />
  );
}

export function OverrideRow({
  children,
  className,
  ...props
}: ComponentPropsWithRef<"div">) {
  return (
    <div
      {...props}
      className={["ui-override-row", className].filter(Boolean).join(" ")}
    >
      <Dot />
      {children}
    </div>
  );
}

export function SceneDot({
  className,
  ...props
}: Omit<ComponentPropsWithRef<"span">, "children">) {
  return (
    <Dot
      {...props}
      className={["ui-reference-dot", className].filter(Boolean).join(" ")}
    />
  );
}
