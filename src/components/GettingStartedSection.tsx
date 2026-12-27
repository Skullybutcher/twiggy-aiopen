import Link from 'next/link';
import McpClientSetupDock from './McpClientSetupDock';
import ScrollReveal from './ScrollReveal';

const steps = [
  { title: 'Start in 10 seconds', body: 'Try the demo or sign in. Review your city, diet, allergens, and budget cap in your profile.',
    links: [['/login', 'Sign in or try the demo'], ['/profile', 'Review profile']] },
  { title: 'Choose Genie or MCP', body: 'Order with Genie in English, Hinglish, or Live Voice Mode. To use an external assistant, create a bearer token and follow its setup instructions.',
    links: [['/chat', 'Open Genie'], ['/restaurants', 'Browse restaurants'], ['/tokens', 'Create a token']] },
  { title: 'Confirm and track live', body: 'Review the guarded cart and safety receipt. Confirm with the button or a spoken approval in Live Mode, then follow the live SSE tracker in chat.',
    links: [['/chat', 'Open chat']] },
];

export default function GettingStartedSection() {
  return (
    <section id="getting-started" aria-labelledby="getting-started-title">
      <h2 id="getting-started-title">Getting Started</h2>
      <div className="gs-grid">
        <div className="gs-steps">
          {steps.map(({ title, body, links }, index) => (
            <ScrollReveal key={title}>
              <article id={`getting-started-step-${index + 1}`} className="gs-card">
                <span className="gs-step-label">Step {index + 1}</span>
                <h3>{title}</h3>
                <p>{body}</p>
                <div className="gs-links">{links.map(([href, label]) => <Link key={href} href={href}>{label} →</Link>)}</div>
              </article>
            </ScrollReveal>
          ))}
        </div>
        <McpClientSetupDock />
      </div>
      <style>{`
        #getting-started { width: min(100%, 1160px); margin-inline: auto; padding: 0 var(--space-12) var(--space-16); }
        #getting-started h2 { font-size: 22px; line-height: 28px; font-weight: 600; letter-spacing: -.015em; margin: 0 0 12px; }
        #getting-started h3 { font-size: 16px; line-height: 22px; font-weight: 600; margin: 0; }
        #getting-started p { color: var(--ink-muted); font-size: 14px; line-height: 20px; margin: 8px 0 12px; }
        #getting-started a { color: var(--ink); }
        .gs-grid { display: grid; grid-template-columns: minmax(0, 1fr); gap: 24px; }
        .gs-card { min-width: 0; padding: var(--space-4); border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--surface); }
        .gs-steps { display: grid; gap: 16px; min-width: 0; }
        .gs-step-label { display: block; margin-bottom: 4px; color: var(--ink-muted); font-size: 11px; line-height: 16px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase; }
        .gs-links { display: flex; flex-wrap: wrap; gap: 8px 14px; font-size: 13px; line-height: 18px; }
        @media (max-width: 1023px) { #getting-started { padding-inline: var(--space-6); } }
        @media (max-width: 639px) { #getting-started { padding: 0 var(--space-4) var(--space-8); } }
      `}</style>
    </section>
  );
}
