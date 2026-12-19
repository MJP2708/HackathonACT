import type { Metadata, Viewport } from 'next';
import { Atkinson_Hyperlegible, Bungee } from 'next/font/google';
import './globals.css';

// One chunky display face + one highly legible body face (designed for low-vision readability).
const display = Bungee({ weight: '400', subsets: ['latin'], variable: '--font-display', display: 'block' });
const body = Atkinson_Hyperlegible({ weight: ['400', '700'], subsets: ['latin'], variable: '--font-body' });

export const metadata: Metadata = {
  title: 'Space Mission',
  description: 'Live-action crew vs impostor game for the school fair',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#070914',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${body.variable}`}>
      <body>{children}</body>
    </html>
  );
}
