export function parseNginxDurationMs(value) {
  if (!value || value === "-") return null;
  const seconds = Number(value.trim().split(/[,\s:]+/)[0]);
  return Number.isFinite(seconds) ? seconds * 1000 : null;
}

export function parseNginxByteCount(value) {
  if (!value || value === "-") return null;
  const bytes = Number(value);
  return Number.isFinite(bytes) ? bytes : null;
}
