import { useEffect, useState, type RefObject } from "react";
import { useDesignStore } from "./use-design-session";
import type { Rect } from "../../bridge/designBridge";

function toBox(rect: Rect, iframe: HTMLIFrameElement | null, wrapper: HTMLDivElement | null) {
  if (!iframe || !wrapper) return null;
  const ir = iframe.getBoundingClientRect();
  const wr = wrapper.getBoundingClientRect();
  return {
    left: ir.left - wr.left + rect.x,
    top: ir.top - wr.top + rect.y,
    width: rect.w,
    height: rect.h,
  };
}

export function DesignOverlay({
  iframeRef,
  wrapperRef,
}: {
  iframeRef: RefObject<HTMLIFrameElement | null>;
  wrapperRef: RefObject<HTMLDivElement | null>;
}) {
  const on = useDesignStore((state) => state.on);
  const hovered = useDesignStore((state) => state.hovered);
  const selected = useDesignStore((state) => state.selected);
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!on) return;
    const update = () => setTick((value) => value + 1);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [on]);

  if (!on) return null;
  const selectedBox = selected ? toBox(selected.rect, iframeRef.current, wrapperRef.current) : null;
  const hoveredBox =
    hovered && (!selected || selected.fid !== hovered.fid)
      ? toBox(hovered.rect, iframeRef.current, wrapperRef.current)
      : null;

  return (
    <div className="pointer-events-none absolute inset-0 z-10" aria-hidden>
      {hoveredBox && hovered ? (
        <div
          className="absolute rounded-[2px] border-2 border-dashed border-brand/70"
          style={{ left: hoveredBox.left, top: hoveredBox.top, width: hoveredBox.width, height: hoveredBox.height }}
        >
          <span className="absolute -top-[22px] left-0 whitespace-nowrap rounded bg-brand px-1.5 py-0.5 text-[11px] leading-4 text-white">
            {hovered.tag} · {hovered.label.slice(0, 24)}
          </span>
        </div>
      ) : null}
      {selected && selectedBox ? (
        <div
          className="absolute rounded-[2px] border-2 border-brand"
          style={{ left: selectedBox.left, top: selectedBox.top, width: selectedBox.width, height: selectedBox.height }}
        >
          {[
            [-4, -4],
            [1, -4],
            [-4, 1],
            [1, 1],
          ]
            .map((pair) => pair as [number, number])
            .map(([hx, hy]) => (
            <span
              key={`${hx}-${hy}`}
              className="absolute h-2 w-2 border border-brand bg-white"
              style={{
                left: hx < 0 ? -4 : "auto",
                right: hx > 0 ? -4 : "auto",
                top: hy < 0 ? -4 : "auto",
                bottom: hy > 0 ? -4 : "auto",
              }}
            />
          ))}
          <span
            className={`absolute left-0 whitespace-nowrap rounded bg-brand px-1.5 py-0.5 text-[11px] leading-4 text-white ${
              selectedBox.top < 24 ? "top-1" : "-top-[22px]"
            }`}
          >
            {selected.tag} · {selected.label.slice(0, 24)}
          </span>
        </div>
      ) : null}
    </div>
  );
}
