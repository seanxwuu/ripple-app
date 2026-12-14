import dns from "node:dns/promises";
import net from "node:net";
import { PUBLIC_DEMO } from "./session";

// Guard for requests to addresses that users type in (custom endpoints,
// webhooks, custom model URLs). On a shared server a user must not be able to
// point the hub at the host's own network: cloud metadata services, admin
// panels, databases. With login on, those URLs must be https and resolve only
// to public addresses, and redirects are refused. On your own computer
// (login off) local tools such as n8n on localhost are allowed.
// Same test as AUTH in auth.ts, repeated here so this file does not depend on the sign-in code.
export const STRICT_URLS = process.env.HUB_AUTH === "1" && !PUBLIC_DEMO && process.env.HUB_ALLOW_PRIVATE_URLS !== "1";

function privateV4(ip: string) {
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || b === 0)) ||
    (a === 198 && (b === 18 || b === 19))
  );
}

export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return privateV4(ip);
  const lower = ip.toLowerCase();
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return privateV4(mapped[1]);
  return lower === "::" || lower === "::1" || lower.startsWith("fc") || lower.startsWith("fd") || /^fe[89ab]/.test(lower) || lower.startsWith("ff") || lower.startsWith("64:ff9b:");
}

export async function assertPublicUrl(raw: string) {
  const url = new URL(raw);
  if (url.protocol !== "https:") throw new Error("On this server, custom addresses must start with https://");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true }).catch(() => []);
  if (!addresses.length) throw new Error(`Could not find ${host}.`);
  if (addresses.some((a) => isPrivateAddress(a.address))) throw new Error(`${host} points to a private or internal address, which is not allowed on this server.`);
}

/** fetch() for user-supplied URLs. */
export async function userFetch(url: string, init: RequestInit = {}) {
  if (!STRICT_URLS) return fetch(url, init);
  await assertPublicUrl(url);
  return fetch(url, { ...init, redirect: "error" });
}
