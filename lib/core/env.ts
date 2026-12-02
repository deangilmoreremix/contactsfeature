/**
 * Environment access that works both in Node (serverless/Netlify) and in Vite builds.
 * Server code reads process.env; Vite-only builds fall back to import.meta.env.
 */
export function getEnv(name: string): string {
  if (typeof process !== "undefined" && process.env && process.env[name]) {
    return process.env[name] as string;
  }
  try {
    const meta = (import.meta as any)?.env;
    if (meta && meta[name]) return meta[name] as string;
  } catch {
    /* import.meta unavailable */
  }
  return "";
}

export function requireEnv(name: string): string {
  const value = getEnv(name);
  if (!value) {
    console.warn(`Missing environment variable: ${name}.`);
    return "";
  }
  return value;
}
