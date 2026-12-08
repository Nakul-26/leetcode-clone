import { useEffect, useRef, useState } from "react";
import { CONFIRM_EVENT } from "../utils/confirmAction";

// Shows the dialogs that confirmAction() raises. Focus starts on Cancel so Enter never
// confirms a destructive action by accident; Escape or a click outside cancels.
export default function ConfirmHost() {
  const [request, setRequest] = useState(null);
  const cancelRef = useRef(null);
  const requestRef = useRef(null);

  const settle = (answer) => {
    const current = requestRef.current;
    if (!current) return;
    requestRef.current = null;
    setRequest(null);
    current.resolve(answer);
  };

  useEffect(() => {
    const onConfirm = (event) => {
      const detail = event.detail;
      if (!detail) return;
      detail.handled = true;
      if (requestRef.current) requestRef.current.resolve(false);
      requestRef.current = detail;
      setRequest(detail);
    };
    window.addEventListener(CONFIRM_EVENT, onConfirm);
    return () => {
      window.removeEventListener(CONFIRM_EVENT, onConfirm);
      if (requestRef.current) requestRef.current.resolve(false);
      requestRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!request) return undefined;
    cancelRef.current?.focus();
    const onKey = (e) => { if (e.key === "Escape") settle(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [request]);

  if (!request) return null;
  return (
    <div className="confirm-backdrop" onClick={() => settle(false)}>
      <div
        className="confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-describedby="confirm-message"
        onClick={(e) => e.stopPropagation()}
      >
        <p id="confirm-message" className="confirm-message">{request.message}</p>
        <div className="confirm-actions">
          <button type="button" ref={cancelRef} className="button button-outline" onClick={() => settle(false)}>
            {request.cancelLabel}
          </button>
          <button
            type="button"
            className={`button ${request.danger ? "button-danger" : ""}`}
            onClick={() => settle(true)}
          >
            {request.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
