import { AUTH, AUTH_COOKIE, openShare, userFromCookie } from "@/lib/auth";

// A demo share link. A valid one signs the visitor in as a guest of that one
// demo workspace and sends them to the hub; anything else goes to the sign-in
// page with a note. Redirects are relative so they work behind the proxy.
//
// Someone already signed in with their own account keeps it: the link does not
// replace their sign-in unless they ask for that (?as=guest), so an admin who
// opens a link they just made stays in their own dashboard.
export async function GET(request: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const headers = new Headers({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  const mine = (request.headers.get("cookie") ?? "").split(/;\s*/).find((c) => c.startsWith(`${AUTH_COOKIE}=`))?.slice(AUTH_COOKIE.length + 1);
  const me = AUTH && mine ? userFromCookie(decodeURIComponent(mine)) : null;
  if (me && !me.guest && new URL(request.url).searchParams.get("as") !== "guest") {
    headers.set("Location", `/demo-notice?link=${encodeURIComponent(token)}`);
    return new Response(null, { status: 303, headers });
  }
  const cookie = AUTH ? openShare(token) : null;
  headers.set("Location", cookie ? "/" : "/login?demo=closed");
  if (cookie) {
    const o = cookie.options;
    headers.append("Set-Cookie", `${cookie.name}=${cookie.value}; Path=${o.path}; Max-Age=${o.maxAge}; HttpOnly; SameSite=Lax${o.secure ? "; Secure" : ""}`);
  }
  return new Response(null, { status: 303, headers });
}
