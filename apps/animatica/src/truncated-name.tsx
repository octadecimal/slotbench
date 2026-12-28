import { useEffect, useLayoutEffect, useRef, useState } from "react";

interface TruncatedNameProps {
  readonly as: "h1" | "b";
  readonly className?: string;
  readonly name: string;
}

export function TruncatedName({
  as: Tag,
  className,
  name,
}: TruncatedNameProps) {
  const ref = useRef<HTMLElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);
  const [truncated, setTruncated] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [position, setPosition] = useState<{ top: number; left: number }>({
    top: 0,
    left: 8,
  });

  const open = truncated && !dismissed && (hovered || focused);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const measure = () => {
      const isCut = el.scrollWidth > el.clientWidth;
      setTruncated(isCut);
      if (!isCut) {
        setHovered(false);
        setFocused(false);
        setDismissed(false);
      }
    };

    measure();
    const resizeObserver = new ResizeObserver(measure);
    resizeObserver.observe(el);
    const mutationObserver = new MutationObserver(measure);
    mutationObserver.observe(el, {
      characterData: true,
      childList: true,
      subtree: true,
    });
    window.addEventListener("resize", measure);
    return () => {
      resizeObserver.disconnect();
      mutationObserver.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [name]);

  useLayoutEffect(() => {
    if (!open) return;
    const anchor = ref.current;
    const tip = tipRef.current;
    if (!anchor || !tip) return;

    const place = () => {
      const anchorRect = anchor.getBoundingClientRect();
      const tipRect = tip.getBoundingClientRect();
      const maxLeft = Math.max(8, window.innerWidth - tipRect.width - 8);
      const left = Math.min(Math.max(8, anchorRect.left), maxLeft);
      const top = Math.min(
        anchorRect.bottom + 6,
        Math.max(8, window.innerHeight - tipRect.height - 8),
      );
      setPosition({ top, left });
    };

    place();
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("resize", place);
    };
  }, [open, name]);

  const setRef = (node: HTMLElement | null) => {
    ref.current = node;
  };

  const fullText = ref.current?.textContent ?? name;

  return (
    <>
      <Tag
        ref={setRef}
        className={className}
        tabIndex={truncated ? 0 : undefined}
        onMouseEnter={() => {
          if (truncated) {
            setDismissed(false);
            setHovered(true);
          }
        }}
        onMouseLeave={() => {
          setHovered(false);
        }}
        onFocus={() => {
          if (truncated) {
            setDismissed(false);
            setFocused(true);
          }
        }}
        onBlur={() => {
          setFocused(false);
          setDismissed(false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") setDismissed(true);
        }}
      >
        {name}
      </Tag>
      {open ? (
        <span
          ref={tipRef}
          aria-hidden="true"
          className="name-tip"
          style={{
            top: `${position.top.toString()}px`,
            left: `${position.left.toString()}px`,
          }}
        >
          {fullText}
        </span>
      ) : null}
    </>
  );
}
