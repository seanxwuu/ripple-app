import crypto from "node:crypto";

// HUB_SECRET is the root secret. Each use gets its own derived key, so the
// key that signs sessions is never the key that encrypts saved API keys.
export function hasSecret() {
  return Boolean(process.env.HUB_SECRET);
}

export function derivedKey(purpose: "session" | "encryption"): Buffer {
  const root = process.env.HUB_SECRET;
  if (!root || root.length < 16) throw new Error("Set HUB_SECRET to a long random value (16+ characters).");
  // The label below is part of the key. Never change it (not even for a rename):
  // doing so would make every saved API key undecryptable and sign everyone out.
  return crypto.createHmac("sha256", root).update(`outbound-hub:${purpose}:v1`).digest();
}
