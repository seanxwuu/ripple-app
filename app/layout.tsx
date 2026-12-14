import type { Metadata } from "next";
import "@fontsource-variable/inter";
import "@fontsource-variable/source-serif-4";
import "@fontsource/cormorant-garamond/400.css";
import "@fontsource/cormorant-garamond/500.css";
import "@fontsource/cormorant-garamond/600.css";
import "@fontsource/cormorant-garamond/700.css";

export const metadata: Metadata = { title: "Ripple", robots: { index: false, follow: false } };

// Sets the theme before the page paints, so a dark-mode user never sees a white flash.
// "system" (or nothing saved) leaves the attribute off and the device setting decides.
// Landing page previews always render light: they show what a prospect will see.
const THEME_SCRIPT = `try{var t=localStorage.getItem("ripple-theme");if(location.pathname.indexOf("/preview")===0)t="light";if(t==="light"||t==="dark")document.documentElement.setAttribute("data-theme",t)}catch(e){}`;

import Translator from "@/components/Translator";
import Asker from "@/components/ask";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} /></head>
      <body>{children}<Asker /><Translator /></body>
    </html>
  );
}
