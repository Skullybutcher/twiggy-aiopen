import type { Metadata } from 'next';
import Link from 'next/link';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Twiggy Genie', template: '%s | Twiggy Genie' },
  description: 'A little less deciding. A little more delicious. Set up your Twiggy Genie profile.',
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>
        <a className="skip-link" href="#main">Skip to content</a>
        <header className="site-header">
          <Link className="brand" href="/" aria-label="Twiggy Genie home"><span className="brand-mark" aria-hidden="true">t.</span>Twiggy <span className="brand-light">Genie</span></Link>
          <nav aria-label="Main navigation"><Link href="/restaurants">Restaurants</Link><Link href="/chat">Chat</Link><Link href="/orders">Orders</Link><Link href="/login">Log in</Link><Link href="/signup">Sign up</Link><Link href="/profile">Profile</Link><Link href="/tokens">Tokens</Link></nav>
        </header>
        <main id="main" tabIndex={-1}>{children}</main>
        <footer className="site-footer"><span>Twiggy Genie</span><span>Good food starts with you.</span></footer>
      </body>
    </html>
  );
}
