// Non-blocking replacement for window.alert(): notify("Saved") shows a toast (ToastHost.jsx)
// and does not stop the page. The type is picked from the wording unless given, so the old
// alert() call sites keep their messages: failures and validation problems show as errors.
export const NOTIFY_EVENT = "app-notify";

const ERROR_WORDS = /\b(fail(ed|ure)?|unable|error|invalid|not supported|cannot|can't|please|already|denied|forbidden|expired)\b/i;

export function inferType(message) {
  return ERROR_WORDS.test(String(message)) ? "error" : "success";
}

export function notify(message, type) {
  const text = message == null ? "" : String(message);
  if (!text || typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(NOTIFY_EVENT, { detail: { message: text, type: type || inferType(text) } }));
}
