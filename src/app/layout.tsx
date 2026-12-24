import type { Metadata } from 'next';
import { IBM_Plex_Mono, Plus_Jakarta_Sans } from 'next/font/google';
import { headers } from 'next/headers';
import { Navbar } from '@/components/Navbar';
import { getSessionUser } from '@/services/auth';
import './globals.css';

const sans = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-sans',
});

const mono = IBM_Plex_Mono({
  subsets: ['latin'],
  weight: ['400', '500'],
  variable: '--font-mono',
});

const initializeTheme = `
  var theme = 'dark';
  try {
    if (localStorage.getItem('twiggy-theme') === 'light') theme = 'light';
  } catch {}
  document.documentElement.dataset.theme = theme;
`;

export const metadata: Metadata = {
  title: { default: 'Twiggy Genie', template: '%s | Twiggy Genie' },
  description: 'A little less deciding. A little more delicious. Set up your Twiggy Genie profile.',
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const request = new Request('http://localhost/', { headers: await headers() });
  const user = await getSessionUser(request).catch(() => null);
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: initializeTheme }} />
      </head>
      <body>
        <a className="skip-link" href="#main">Skip to content</a>
        <Navbar key={user?.userId ?? 'guest'} email={user?.email ?? null} />
        <main id="main" tabIndex={-1}>{children}</main>
        <footer className="site-footer"><span>Twiggy Genie</span><span>Good food starts with you.</span></footer>
      </body>
    </html>
  );
}
