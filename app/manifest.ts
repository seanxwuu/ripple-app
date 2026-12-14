import type { MetadataRoute } from "next";

// What a phone or computer uses when Ripple is installed as an app. Without it the
// browser falls back to the tab icon, which has no background.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Ripple",
    short_name: "Ripple",
    start_url: "/",
    display: "standalone",
    background_color: "#0b7f7a",
    theme_color: "#f6f5f1",
    icons: [
      { src: "/brand/app-icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/brand/app-icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/brand/app-icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
