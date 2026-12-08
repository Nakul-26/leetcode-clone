// Non-blocking replacement for window.confirm(): `await confirmAction("Delete it?")` shows a
// dialog (components/ConfirmHost.jsx) and resolves true on confirm, false on cancel/Escape.
// If no host is mounted (a bare test render) it falls back to the browser's own confirm.
export const CONFIRM_EVENT = "app-confirm";

export function confirmAction(message, { confirmLabel = "Confirm", cancelLabel = "Cancel", danger = false } = {}) {
  if (typeof window === "undefined") return Promise.resolve(false);
  return new Promise((resolve) => {
    const detail = { message: String(message), confirmLabel, cancelLabel, danger, resolve, handled: false };
    window.dispatchEvent(new CustomEvent(CONFIRM_EVENT, { detail }));
    if (!detail.handled) resolve(window.confirm(detail.message));
  });
}
