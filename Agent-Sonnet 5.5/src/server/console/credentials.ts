import crypto from "node:crypto";
import fs from "node:fs";
import { masterKeyBytes } from "./settings";
import { dataFile } from "./paths";

/**
 * Console login. The password is configured ON THE PC by
 * `node scripts/set-console-password.mjs` and stored as a scrypt hash only.
 * There is no default login anywhere. A hash may also come from the env var
 * DESKTOPAGENT_CONSOLE_HASH (same format).
 */
function readHash(): string | null {
  const env = process.env.DESKTOPAGENT_CONSOLE_HASH;
  if (env && env.startsWith("scrypt$")) return env.trim();
  try {
    const t = fs.readFileSync(dataFile("console.credentials"), "utf8").trim();
    return t.startsWith("scrypt$") ? t : null;
  } catch {
    return null;
  }
}

export function credentialsConfigured(): boolean {
  return readHash() !== null;
}

const G = globalThis as typeof globalThis & { __damLogin?: { fails: number; lockUntil: number } };

export function verifyPassword(password: string): { ok: boolean; error?: string } {
  if (!G.__damLogin) G.__damLogin = { fails: 0, lockUntil: 0 };
  const st = G.__damLogin;
  if (Date.now() < st.lockUntil) {
    return { ok: false, error: `Too many attempts. Try again in ${Math.ceil((st.lockUntil - Date.now()) / 1000)}s.` };
  }
  const h = readHash();
  if (!h) return { ok: false, error: "No console login is configured." };
  const [, n, r, p, salt, hash] = h.split("$");
  const N = Number(n);
  const R = Number(r);
  const P = Number(p);
  if (!(N >= 1024 && N <= 1 << 17) || !(R >= 1 && R <= 16) || !(P >= 1 && P <= 4) || !salt || !hash) {
    return { ok: false, error: "Stored credentials are malformed. Re-run the password script." };
  }
  const expected = Buffer.from(hash, "base64");
  let ok = false;
  try {
    const got = crypto.scryptSync(password, Buffer.from(salt, "base64"), expected.length, {
      N,
      r: R,
      p: P,
      maxmem: 256 * 1024 * 1024,
    });
    ok = got.length === expected.length && crypto.timingSafeEqual(got, expected);
  } catch {
    ok = false;
  }
  if (ok) {
    st.fails = 0;
    return { ok: true };
  }
  st.fails += 1;
  if (st.fails >= 5) {
    st.lockUntil = Date.now() + 30_000;
    st.fails = 0;
  }
  return { ok: false, error: "Wrong password." };
}

/* Stateless signed session (survives restart, invalidated when the password changes). */
function sessionKey(): Buffer {
  const h = readHash() || "none";
  return crypto.createHmac("sha256", masterKeyBytes()).update(h).digest();
}

export function issueSession(): string {
  const exp = Date.now() + 30 * 24 * 3600 * 1000;
  const sig = crypto.createHmac("sha256", sessionKey()).update(String(exp)).digest("hex");
  return `${exp}.${sig}`;
}

export function verifySession(token: string | undefined | null): boolean {
  if (!token || !credentialsConfigured()) return false;
  const [exp, sig] = token.split(".");
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const want = crypto.createHmac("sha256", sessionKey()).update(exp).digest("hex");
  const a = Buffer.from(sig);
  const b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
