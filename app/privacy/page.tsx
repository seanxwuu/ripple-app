import "../globals.css";
import Link from "next/link";
import { mailSettings } from "@/lib/mailer";

export const dynamic = "force-dynamic";
export const metadata = { title: "Privacy Policy · Ripple" };

export default function Page() {
  let contact = "";
  try { contact = mailSettings().from; } catch {}
  return (
    <main style={{ maxWidth: 720, margin: "0 auto", padding: "48px 20px 80px" }}>
      <p className="small muted"><Link href="/login">Ripple</Link></p>
      <h1 style={{ marginTop: 8 }}>Privacy Policy</h1>
      <div className="stack" style={{ marginTop: 20, lineHeight: 1.6 }}>
        <p>Ripple is a private tool for making short videos and publishing them to social media accounts. This page says what it stores and what it does with it.</p>
        <h2>What is stored</h2>
        <p>Your email address and a hashed password, so you can sign in. The videos, pictures, audio, captions, posts and brand notes you create or upload. The access tokens and API keys of the accounts and tools you connect, encrypted on this server. For connected platform accounts: the account's name or handle, the posts Ripple published, their public numbers (views, likes, comments, shares), and comments on those posts with their authors' public names. A log of sign-ins and administrative actions.</p>
        <h2>How it is used</h2>
        <p>Only to do what you ask: to publish your content to the accounts you connected, to show you how it performed, and to draft or send replies to comments. Text you write, and comments on your posts, are sent to the AI model your workspace has connected in order to write captions and replies. Prompts and reference files are sent to the video, image and audio tools you choose in order to generate media.</p>
        <h2>What is not done</h2>
        <p>Your data is not sold, not used for advertising, and not shared with anyone other than the services you connect. Ripple has no analytics or tracking scripts and sets only the cookie that keeps you signed in.</p>
        <h2>TikTok, YouTube, Meta and X data</h2>
        <p>Ripple uses each platform's official API with the permissions you grant when you sign in or paste a key: basic profile information, publishing content, and reading the statistics and comments of your own posts. This data stays on this server and is used only inside your workspace. Ripple's use of YouTube data follows the YouTube API Services Terms of Service and the Google Privacy Policy.</p>
        <h2>Removing your data</h2>
        <p>Disconnecting an account on the Connections screen deletes its saved tokens at once. You can also withdraw Ripple's access in that platform's own security settings. Posts and files can be deleted from inside Ripple, and a workspace and everything in it can be erased by its administrator on request.</p>
        <h2>Where it is kept</h2>
        <p>On the server that runs this site, with encrypted backups. Access is limited to the people invited to your workspace and the site's administrator.</p>
        <h2>Contact</h2>
        <p>{contact ? <>Questions about this page go to <a href={`mailto:${contact}`}>{contact}</a>.</> : "Questions about this page go to the person who runs this site and invited you to it."}</p>
      </div>
    </main>
  );
}
