import type { Metadata, Viewport } from 'next';
import '@fontsource/barlow/400.css';
import '@fontsource/barlow/500.css';
import '@fontsource/barlow/600.css';
import '@fontsource/barlow/700.css';
import '@fontsource/barlow-condensed/600.css';
import '@fontsource/barlow-condensed/700.css';
import '@fontsource/barlow-condensed/800.css';
import './globals.css';
import { SessionProvider } from '@/lib/session';
import { AppShellClient } from '@/components/AppShellClient';

export const metadata: Metadata = {
  title: { default: 'COMPTOIR', template: '%s · COMPTOIR' },
  description: 'Caisse et stock de la buvette du club — par MJAGENCY',
  applicationName: 'COMPTOIR',
  appleWebApp: { capable: true, title: 'COMPTOIR', statusBarStyle: 'black-translucent' },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  themeColor: '#0c1b33',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    <html lang="fr" className="h-full antialiased">
      <body className="min-h-full">
        <SessionProvider>
          <AppShellClient />
          {children}
        </SessionProvider>
      </body>
    </html>
  );
}
