import "../globals.css";
import Link from "next/link";
import { mailSettings } from "@/lib/mailer";

export const dynamic = "force-dynamic";
export const metadata = { title: "Terms of Service · Ripple" };

export default function Page() {
  let contact = "";
  try { contact = mailSettings().from; } catch {}
  return (
    <main style={{ maxWidth: 720, margin: "0 auto", padding: "48px 20px 80px" }}>
      <p className="small muted"><Link href="/login">Ripple</Link></p>
      <h1 style={{ marginTop: 8 }}>Terms of Service</h1>
      <div className="stack" style={{ marginTop: 20, lineHeight: 1.6 }}>
        <p>Ripple is a private tool for making short videos and publishing them to social media accounts. Accounts are by invitation only. By using it you agree to these terms.</p>
        <h2>What Ripple does</h2>
        <p>Ripple lets a signed-in person make videos, pictures and audio with the AI tools they have connected, write captions, and publish that content to the TikTok, Instagram, Facebook, YouTube and X accounts they have connected. It also reads how those posts performed and, where a platform allows it, reads and answers comments on them.</p>
        <h2>Your accounts and content</h2>
        <p>You connect each account yourself and can disconnect it at any time from the Connections screen. Ripple only posts to an account when a signed-in person asks it to, approves a draft, schedules a post, or switches on automatic replies. You are responsible for what you publish, for having the rights to it, and for following each platform's own terms and community guidelines, including labelling AI-generated content where a platform asks for it.</p>
        <h2>Acceptable use</h2>
        <p>Do not use Ripple to publish unlawful, deceptive, infringing or abusive content, to send spam, or to get around a platform's limits. Access can be removed for misuse.</p>
        <h2>Third-party services</h2>
        <p>Ripple works through services you connect, each under its own terms and prices. Ripple does not control them and is not responsible for their availability, their decisions about your content, or what they charge you.</p>
        <h2>No warranty</h2>
        <p>Ripple is provided as it is, without warranties. To the extent the law allows, its operator is not liable for lost data, lost revenue, or content that a platform rejects, removes or limits.</p>
        <h2>Changes</h2>
        <p>These terms may be updated. Continuing to use Ripple after a change means you accept the updated terms.</p>
        <h2>Contact</h2>
        <p>{contact ? <>Questions about this page go to <a href={`mailto:${contact}`}>{contact}</a>.</> : "Questions about this page go to the person who runs this site and invited you to it."}</p>
      </div>
    </main>
  );
}
