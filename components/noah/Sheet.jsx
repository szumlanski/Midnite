import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon";

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

// Dialog: bottom sheet on phones, centered on desktop (CSS in noah.css). Escape closes, focus is trapped.
export function Sheet({ title, subtitle, onClose, footer, children, wide = false, label }) {
  const ref = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const prev = document.activeElement;
    const root = ref.current;
    const first = root && root.querySelector("[data-autofocus]");
    (first || (root && root.querySelector(FOCUSABLE)) || root)?.focus();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e) => {
      if (e.key === "Escape") { e.stopPropagation(); closeRef.current?.(); return; }
      if (e.key !== "Tab" || !root) return;
      const items = [...root.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      if (!items.length) return;
      const a = items[0], z = items[items.length - 1];
      if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); }
      else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.body.style.overflow = overflow;
      if (prev && prev.focus) prev.focus();
    };
  }, []);

  if (typeof document === "undefined") return null;
  return createPortal(
    <div className="nz-sheet-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
      <div
        className="nz-sheet" ref={ref} role="dialog" aria-modal="true" aria-label={label || title} tabIndex={-1}
        style={wide ? { width: "min(760px, 100%)" } : undefined}
      >
        <div className="nz-sheet__head">
          <div style={{ minWidth: 0 }}>
            <h2 className="nz-sheet__title">{title}</h2>
            {subtitle ? <p className="nz-small nz-muted nz-ellipsis">{subtitle}</p> : null}
          </div>
          <button type="button" className="nz-iconbtn" onClick={onClose} aria-label="Close"><Icon name="x" /></button>
        </div>
        <div className="nz-sheet__body">{children}</div>
        {footer ? <div className="nz-sheet__foot">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
}
