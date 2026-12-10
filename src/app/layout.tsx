import type { Metadata, Viewport } from 'next';
import { Noto_Sans_Thai } from 'next/font/google';
import { Analytics } from '@vercel/analytics/react';
import { PwaRegister } from '@/components/pwa/pwa-register';

// § dev: Analytics inject script จาก va.vercel-scripts.com ซึ่ง CSP ของโปรเจกต์ไม่ยอมรับ
//   ทำให้ console error ทุกหน้าใน local — ติดเฉพาะ development ไม่กระทบ production
const isDev = process.env.NODE_ENV === 'development';
import { OfflineIndicator } from '@/components/pwa/offline-indicator';
import { COPY } from '@/lib/copy';
import '../styles/tokens.css';

/**
 * Noto Sans Thai — self-host ผ่าน next/font/google (ดาวน์โหลดครั้งเดียวตอน build
 * แล้วให้บริการจาก origin เรา ไม่ผ่าน Google CDN ตอน runtime → สอดคล้อง H10)
 * สร้างตัวแปร --font-noto ให้ tokens.css อ้างอิง
 */
const noto = Noto_Sans_Thai({
  subsets: ['thai', 'latin'],
  weight: ['400', '600', '700'],
  variable: '--font-noto',
  display: 'swap',
  preload: true,
});

const baseUrl = process.env.AUTH_URL || 'http://localhost:3000';

export const metadata: Metadata = {
  metadataBase: new URL(baseUrl),
  title: {
    default: `อบต.หัวงัว — ${COPY.INTAKE_LABEL}/${COPY.TRACK_LABEL}บริการสาธารณูปโภค`,
    template: '%s · อบต.หัวงัว',
  },
  description:
    `ระบบ${COPY.INTAKE_LABEL}/${COPY.TRACK_LABEL}บริการสาธารณูปโภค ${COPY.ORG_FULL} (อ.ยางตลาด จ.กาฬสินธุ์) — แจ้งเรื่องได้ ติดตามได้ ตรวจสอบได้`,
  applicationName: 'อบต.หัวงัว Citizen Help',
  keywords: [
    'อบต.หัวงัว',
    COPY.INTAKE_LABEL,
    COPY.TRACK_LABEL,
    'บริการสาธารณูปโภค',
    'ยางตลาด',
    'กาฬสินธุ์',
    'ร้องเรียก',
    'ร้องทุกข์',
  ],
  authors: [{ name: COPY.ORG_FULL }],
  creator: COPY.ORG_FULL,
  icons: {
    icon: [
      { url: '/icon.svg', type: 'image/svg+xml' },
    ],
    shortcut: '/icon.svg',
    apple: '/icon.svg',
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'อบต.หัวงัว',
  },
  openGraph: {
    type: 'website',
    locale: 'th_TH',
    url: baseUrl,
    siteName: 'อบต.หัวงัว Citizen Help',
    title: `อบต.หัวงัว — ${COPY.INTAKE_LABEL}/${COPY.TRACK_LABEL}บริการสาธารณูปโภค`,
    description:
      `ระบบ${COPY.INTAKE_LABEL}/${COPY.TRACK_LABEL}บริการสาธารณูปโภค ${COPY.ORG_FULL} (อ.ยางตลาด จ.กาฬสินธุ์)`,
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-image-preview': 'large',
    },
  },
};

/**
 * themeColor = สีแถบ browser บนมือถือ ต้องตรงกับ --color-surface ของแต่ละธีม
 *
 * § ต้องเป็น hex ไม่ใช่ oklch — meta[name=theme-color] ยังไม่รองรับ oklch ในหลาย
 * browser ค่าด้านล่างจึงเป็นผลแปลงจาก token โดยตรง (ไม่ใช่สีที่เลือกเอง):
 *   light = oklch(99% 0.005 255)  → #fafcff
 *   dark  = oklch(15% 0.015 255)  → #070b11
 * ถ้าเปลี่ยน --color-surface ต้องแปลงใหม่แล้วมาแก้ที่นี่ด้วย
 */
export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#fafcff' },
    { media: '(prefers-color-scheme: dark)', color: '#070b11' },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="th" data-theme="light" className={noto.variable} suppressHydrationWarning>
      <body>
        <PwaRegister />
        <OfflineIndicator />
        <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[60] focus:rounded-md focus:bg-accent-strong focus:px-4 focus:py-2 focus:text-on-accent">ข้ามไปเนื้อหาหลัก</a>
        {children}
        {!isDev && <Analytics />}
      </body>
    </html>
  );
}
