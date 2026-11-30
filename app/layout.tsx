import type { Metadata } from "next";
import { Bricolage_Grotesque } from "next/font/google";
import "./globals.css";
import { TopBar } from "@/components/TopBar";
import { OrderBanner } from "@/components/OrderBanner";

// The body font for every page (the logo has its own: components/Logo.tsx)
const body = Bricolage_Grotesque({
  variable: "--font-body",
  subsets: ["latin"],
});

// Page title and description shown by browsers and search engines
export const metadata: Metadata = {
  title: "Foodie",
  description: "Order from restaurants near you in Pereira.",
};

// Wraps every page, so the font and global styles apply everywhere
export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className={`${body.variable} font-sans antialiased`}>
        {/* The top bar with the logo and the cart link (FR16); it hides itself on the Load and Login pages */}
        <TopBar />
        {children}
        {/* FR31: the active-order banner; it hides itself when logged out, on the Tracking page and on Account */}
        <OrderBanner />
      </body>
    </html>
  );
}
