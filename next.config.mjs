// Browser-side protections sent with every page. The app loads nothing from
// other sites, so everything is locked to its own origin; inline scripts and
// styles stay allowed because the framework uses them.
const securityHeaders = [
  { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Type checking runs in CI. The Docker build skips it so the image can be
  // built on a 1 GB server without running out of memory.
  typescript: { ignoreBuildErrors: process.env.SKIP_TYPECHECK === "1" },
  poweredByHeader: false,
  // TikTok's site verification file, saved on the TikTok connection, is answered at the top of the site.
  async rewrites() {
    return [{ source: "/:file(tiktok[A-Za-z0-9_-]+\\.txt)", destination: "/api/site-file/:file" }];
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};
export default nextConfig;
