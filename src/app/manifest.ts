import type { MetadataRoute } from "next";

// Lets Chrome install Pay Alone as an app, so it is in the Windows Start menu (Windows key, type "Pay Alone", Enter)
// and on a phone's home screen. A screen reader then announces it by name like any other program.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Pay Alone",
    short_name: "Pay Alone",
    description: "Pay by voice, alone. Approve with your fingerprint or PIN.",
    start_url: "/",
    display: "standalone",
    background_color: "#f6f3ec",
    theme_color: "#0f3b30",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icon-512-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
