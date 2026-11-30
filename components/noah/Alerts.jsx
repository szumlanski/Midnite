import { useSyncExternalStore } from "react";
import { Sheet } from "./Sheet";
import { Icon } from "./Icon";

// Tiny in-repo toast + confirm. Never use window.alert / window.confirm.
let state = { toasts: [], confirm: null };
const listeners = new Set();
const emit = () => { state = { ...state }; listeners.forEach((l) => l()); };
const subscribe = (l) => { listeners.add(l); return () => listeners.delete(l); };
const snap = () => state;
const serverSnap = () => state;
let nextId = 1;

export function toast(message, { tone = "ok", ms = 3600 } = {}) {
  const id = nextId++;
  state.toasts = [...state.toasts, { id, message, tone }];
  emit();
  setTimeout(() => { state.toasts = state.toasts.filter((t) => t.id !== id); emit(); }, ms);
}

export function confirmAlert(title, { message = "", action = "OK", destructive = false } = {}) {
  return new Promise((resolve) => { state.confirm = { title, message, action, destructive, resolve }; emit(); });
}

export function AlertHost() {
  const s = useSyncExternalStore(subscribe, snap, serverSnap);
  const done = (v) => { const c = state.confirm; state.confirm = null; emit(); c?.resolve(v); };
  return (
    <>
      <div className="nz-toasts" role="status" aria-live="polite">
        {s.toasts.map((t) => (
          <div key={t.id} className={`nz-toast nz-toast--${t.tone}`}>
            <Icon name={t.tone === "error" ? "alert" : "check"} size={18} />
            <span>{t.message}</span>
          </div>
        ))}
      </div>
      {s.confirm ? (
        <Sheet
          title={s.confirm.title} onClose={() => done(false)} label={s.confirm.title}
          footer={(
            <>
              <button type="button" className="nz-btn nz-btn--secondary" onClick={() => done(false)}>Cancel</button>
              <button type="button" data-autofocus className={`nz-btn ${s.confirm.destructive ? "nz-btn--danger" : "nz-btn--primary"}`} onClick={() => done(true)}>{s.confirm.action}</button>
            </>
          )}
        >
          {s.confirm.message ? <p>{s.confirm.message}</p> : null}
        </Sheet>
      ) : null}
    </>
  );
}
