import { useEffect, useRef, useState } from "react";
import { NOTIFY_EVENT } from "../utils/notify";

const SHOW_MS = { error: 7000, success: 4000 };
const MAX_VISIBLE = 4;

// Shows the toasts that notify() raises. Errors are announced to screen readers right away
// (role="alert"), the rest politely (role="status"); each can be dismissed, and goes by itself.
export default function ToastHost() {
  const [toasts, setToasts] = useState([]);
  const nextId = useRef(1);
  const timers = useRef(new Map());

  const dismiss = (id) => {
    clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setToasts((list) => list.filter((t) => t.id !== id));
  };

  useEffect(() => {
    const onNotify = (event) => {
      const { message, type } = event.detail || {};
      if (!message) return;
      const id = nextId.current++;
      setToasts((list) => [...list.slice(-(MAX_VISIBLE - 1)), { id, message, type }]);
      timers.current.set(id, setTimeout(() => dismiss(id), SHOW_MS[type] || SHOW_MS.success));
    };
    window.addEventListener(NOTIFY_EVENT, onNotify);
    const pending = timers.current;
    return () => {
      window.removeEventListener(NOTIFY_EVENT, onNotify);
      pending.forEach(clearTimeout);
      pending.clear();
    };
  }, []);

  if (!toasts.length) return null;
  return (
    <div className="toast-host" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.type}`} role={t.type === "error" ? "alert" : "status"}>
          <span className="toast-message">{t.message}</span>
          <button type="button" className="toast-close" aria-label="Dismiss notification" onClick={() => dismiss(t.id)}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
