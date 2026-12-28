import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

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
  const tipId = useId();
  const [truncated, setTruncated] = useState(false);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ top: number; left: number }>({
    top: 0,
    left: 8,
  });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const measure = () => {
      const isCut = el.scrollWidth > el.clientWidth;
      setTruncated(isCut);
      if (!isCut) setOpen(false);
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
        aria-describedby={truncated && open ? tipId : undefined}
        onMouseEnter={() => {
          if (truncated) setOpen(true);
        }}
        onMouseLeave={() => {
          setOpen(false);
        }}
        onFocus={() => {
          if (truncated) setOpen(true);
        }}
        onBlur={() => {
          setOpen(false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") setOpen(false);
        }}
      >
        {name}
      </Tag>
      {truncated && open ? (
        <span
          ref={tipRef}
          id={tipId}
          role="tooltip"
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
