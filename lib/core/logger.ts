type LogLevel = "debug" | "info" | "warn" | "error";

const LOG_LEVEL_MAP: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };
const MIN_LEVEL = LOG_LEVEL_MAP[(process.env['LOG_LEVEL'] as LogLevel) || "info"] || 1;

const PII_PATTERNS = [
  { regex: /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, replacement: "[EMAIL_REDACTED]" },
  { regex: /\b\d{3}[-.]?\d{3}[-.]?\d{4}\b/g, replacement: "[PHONE_REDACTED]" },
];

function redactPII(value: string): string {
  let result = value;
  for (const { regex, replacement } of PII_PATTERNS) {
    result = result.replace(new RegExp(regex.source, regex.flags), replacement);
  }
  return result;
}

function redactObject(obj: unknown): unknown {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj === "string") return redactPII(obj);
  if (Array.isArray(obj)) return obj.map(redactObject);
  if (typeof obj === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
      const lowerKey = key.toLowerCase();
      if (
        ["body", "html", "text", "authorization", "content", "prompt", "input", "output", "args", "arguments", "req", "payload"].includes(lowerKey) ||
        lowerKey.endsWith("_html") || lowerKey.endsWith("_text") || lowerKey.endsWith("body")
      ) {
        result[key] = "[REDACTED]";
      } else if ((lowerKey.includes("email") || lowerKey.includes("phone") || lowerKey === "from" || lowerKey === "to") && !lowerKey.endsWith("id")) {
        result[key] = typeof value === "string" ? "[REDACTED]" : (value && typeof value === "object" ? redactObject(value) : value);
      } else if (lowerKey.includes("key") || lowerKey.includes("secret") || lowerKey.includes("token") || lowerKey.includes("password")) {
        result[key] = "[REDACTED]";
      } else {
        result[key] = typeof value === "object" ? redactObject(value) : typeof value === "string" ? redactPII(value) : value;
      }
    }
    return result;
  }
  return obj;
}

let _correlationId: string | null = null;

function emit(level: LogLevel, msg: string, meta?: unknown): void {
  if (LOG_LEVEL_MAP[level] < MIN_LEVEL) return;

  const entry: Record<string, unknown> = {
    ts: new Date().toISOString(),
    level,
    mod: "SmartCRM",
    msg: redactPII(msg),
  };

  if (_correlationId) entry['correlationId'] = _correlationId;
  if (meta) entry['meta'] = redactObject(meta);

  const method = level === "error" ? console.error : level === "warn" ? console.warn : console.log;
  method(JSON.stringify(entry));
}

export const logger = {
  debug: (msg: string, meta?: unknown) => emit("debug", msg, meta),
  info: (msg: string, meta?: unknown) => emit("info", msg, meta),
  warn: (msg: string, meta?: unknown) => emit("warn", msg, meta),
  error: (msg: string, meta?: unknown) => emit("error", msg, meta),
  setCorrelationId: (id: string | null) => { _correlationId = id; },
};

export function generateCorrelationId(): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).substring(2, 8);
  return `${ts}-${rand}`;
}
