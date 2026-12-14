import { AUTH, AUTH_COOKIE, openTrial, userFromCookie } from "@/lib/auth";

// The public trial link. Each visitor gets a workspace of their own, tied to
// their browser, so nothing they connect or upload is visible to anyone else
// who opens the same link. Coming back with the same browser returns to the
// same workspace; someone already signed in just goes to their own.
export async function GET(request: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const headers = new Headers({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  const go = (to: string) => { headers.set("Location", to); return new Response(null, { status: 303, headers }); };
  if (!AUTH) return go("/login?trial=closed");
  const mine = (request.headers.get("cookie") ?? "").split(/;\s*/).find((c) => c.startsWith(`${AUTH_COOKIE}=`))?.slice(AUTH_COOKIE.length + 1);
  if (mine && userFromCookie(decodeURIComponent(mine))) return go("/");
  const opened = openTrial(token);
  if (!opened) return go("/login?trial=closed");
  if (opened === "full") return go("/login?trial=full");
  const { cookie } = opened;
  headers.append("Set-Cookie", `${cookie.name}=${cookie.value}; Path=${cookie.options.path}; Max-Age=${cookie.options.maxAge}; HttpOnly; SameSite=Lax${cookie.options.secure ? "; Secure" : ""}`);
  return go("/");
}
