import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "NeuroPrompt — face channel",
  description:
    "Client-side webcam state estimation fed into a Claude system prompt, shown side by side against an unadapted baseline.",
};

// Deliberately no next/font/google: the app must build and run on venue wifi,
// and a system monospace stack is the right voice for an instrument anyway.
export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="h-full min-h-full">{children}</body>
    </html>
  );
}
