import crypto from "node:crypto";

// OAuth 1.0a request signing (HMAC-SHA1), as X requires for user-context calls.
// Kept free of other imports so it can be checked against published test vectors.
export type OAuth1Keys = { consumerKey: string; consumerSecret: string; token: string; tokenSecret: string };

const pct = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export function oauth1Header(method: string, url: string, keys: OAuth1Keys, nonce = crypto.randomBytes(16).toString("hex"), timestamp = String(Math.floor(Date.now() / 1000))) {
  const oauth: Record<string, string> = {
    oauth_consumer_key: keys.consumerKey,
    oauth_nonce: nonce,
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: timestamp,
    oauth_token: keys.token,
    oauth_version: "1.0",
  };
  // A JSON body is not part of the signature; only the OAuth and query parameters are.
  const parsed = new URL(url);
  const params = [...Object.entries(oauth), ...parsed.searchParams.entries()]
    .map(([k, v]) => [pct(k), pct(v)])
    .sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1));
  const base = [method.toUpperCase(), pct(`${parsed.origin}${parsed.pathname}`), pct(params.map(([k, v]) => `${k}=${v}`).join("&"))].join("&");
  oauth.oauth_signature = crypto.createHmac("sha1", `${pct(keys.consumerSecret)}&${pct(keys.tokenSecret)}`).update(base).digest("base64");
  return `OAuth ${Object.entries(oauth).map(([k, v]) => `${pct(k)}="${pct(v)}"`).join(", ")}`;
}
