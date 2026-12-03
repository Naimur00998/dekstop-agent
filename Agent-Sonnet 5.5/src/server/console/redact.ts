/**
 * The redactor. EVERY output path (tool results, activity log, memory, chat
 * messages, UI events, log files) passes through here before storage/display.
 */
const G = globalThis as typeof globalThis & { __damSecrets?: Set<string> };

function secrets(): Set<string> {
  if (!G.__damSecrets) G.__damSecrets = new Set();
  return G.__damSecrets;
}

/** Register a literal secret (provider key, typed secret...) so it is scrubbed everywhere. */
export function registerSecret(value: string | null | undefined): void {
  if (value && value.length >= 4) secrets().add(value);
}

export function unregisterSecret(value: string | null | undefined): void {
  if (value) secrets().delete(value);
}

function luhn(digits: string): boolean {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

const R = "[redacted]";

export function redact(input: string): string {
  if (!input) return input;
  let s = input;
  for (const lit of secrets()) {
    if (s.includes(lit)) s = s.split(lit).join(R);
  }
  s = s.replace(/\b(?:sk|pk|rk|xai|gsk|ghp|gho|github_pat|AIza)[-_A-Za-z0-9]{16,}/g, R);
  s = s.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, `Bearer ${R}`);
  s = s.replace(
    /((?:api[_-]?key|token|secret|password|passwd|pwd|authorization|cookie)["']?\s*[:=]\s*["']?)([^\s"',;]{4,})/gi,
    `$1${R}`,
  );
  s = s.replace(/\b[A-Fa-f0-9]{40,}\b/g, R);
  s = s.replace(/\b[A-Za-z0-9_-]{48,}\b/g, R);
  s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]");
  s = s.replace(/\b(?:\d[ -]?){13,19}\b/g, (m) => {
    const d = m.replace(/[^0-9]/g, "");
    return d.length >= 13 && d.length <= 19 && luhn(d) ? "[card]" : m;
  });
  return s;
}

export function redactDeep<T>(value: T, depth = 0): T {
  if (depth > 8) return value;
  if (typeof value === "string") return redact(value) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, depth + 1)) as unknown as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/^(base64|imageBase64)$/i.test(k)) out[k] = v;
      else out[k] = redactDeep(v, depth + 1);
    }
    return out as T;
  }
  return value;
}

/** Truncate for logs / model context. */
export function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}…[+${s.length - max} chars]` : s;
}
