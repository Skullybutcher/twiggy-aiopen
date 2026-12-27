'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import ScrollReveal from './ScrollReveal';

const tabs = ['Claude Desktop / Claude Code', 'Cursor / Windsurf', 'VS Code / OpenCode', 'cURL'];
const token = 'Bearer <YOUR_TWIGGY_TOKEN>';

const replaceToken = <>Replace <code>&lt;YOUR_TWIGGY_TOKEN&gt;</code> with a token from <Link href="/tokens">/tokens</Link>.</>;
const setupSteps = {
  'Claude Desktop': [
    <>Open <code>Settings → Developer → Edit Config</code>. macOS: <code>~/Library/Application Support/Claude/claude_desktop_config.json</code>. Windows: <code>{'%APPDATA%\\Claude\\claude_desktop_config.json'}</code>.</>,
    <>Merge the <code>twiggy</code> entry into <code>mcpServers</code>. {replaceToken}</>,
    <>Fully quit and reopen Claude Desktop, then ask it to search Twiggy menus.</>,
  ],
  'Claude Code': [
    <>{replaceToken}</>,
    <>Run the command in a terminal to register the <code>twiggy</code> Streamable HTTP server.</>,
    <>Verify with <code>claude mcp list</code>, then start <code>claude</code> and ask it to browse Twiggy.</>,
  ],
  Cursor: [
    <>Open <code>.cursor/mcp.json</code> in your project or <code>~/.cursor/mcp.json</code> via <code>Settings → MCP</code>.</>,
    <>Merge the entry into <code>mcpServers</code>. {replaceToken}</>,
    <>Save and refresh <code>twiggy</code> in Cursor’s MCP settings.</>,
  ],
  Windsurf: [
    <>Open <code>~/.codeium/windsurf/mcp_config.json</code> or choose <code>Settings → Cascade → MCP Servers → View raw config</code>.</>,
    <>Merge the entry into <code>mcpServers</code>. {replaceToken}</>,
    <>Save and click <code>Refresh</code> in Cascade’s MCP panel.</>,
  ],
  'VS Code': [
    <>Open <code>.vscode/mcp.json</code> or run <code>MCP: Open User Configuration</code> from the Command Palette.</>,
    <>Merge the entry into <code>servers</code>. {replaceToken}</>,
    <>Save, then use <code>MCP: List Servers → twiggy → Start</code> and open Copilot Chat in Agent mode.</>,
  ],
  OpenCode: [
    <>Open <code>opencode.json</code> in your project or <code>~/.config/opencode/opencode.json</code> for user-wide setup.</>,
    <>Merge the entry into <code>mcp.servers</code> in OpenCode v2. {replaceToken}</>,
    <>Restart OpenCode, then ask it to search Twiggy restaurants or check your cart.</>,
  ],
  cURL: [
    <>{replaceToken}</>,
    <>Run the <code>curl</code> command in a Bash-compatible terminal to initialize the Streamable HTTP connection.</>,
    <>Check the negotiated protocol, then send <code>notifications/initialized</code> and <code>tools/list</code> with the same authorization header.</>,
  ],
};

function clientGroups(url: string) {
  const headers = { Authorization: token };
  const json = (config: object) => JSON.stringify(config, null, 2);
  const mcp = (settings: object) => json({ mcpServers: { twiggy: settings } });
  return [
    [
      { name: 'Claude Desktop', location: 'claude_desktop_config.json', text: mcp({
        command: 'npx',
        args: ['-y', 'mcp-remote', url, '--transport', 'http-only', '--header', 'Authorization:${TWIGGY_AUTH_HEADER}', '--no-oauth'],
        env: { TWIGGY_AUTH_HEADER: token },
      }) },
      { name: 'Claude Code', location: 'Terminal', text: `claude mcp add --transport http twiggy "${url}" --header "Authorization: ${token}"` },
    ],
    [
      { name: 'Cursor', location: '.cursor/mcp.json', text: mcp({ url, headers }) },
      { name: 'Windsurf', location: 'mcp_config.json', text: mcp({ serverUrl: url, headers }) },
    ],
    [
      { name: 'VS Code', location: '.vscode/mcp.json', text: json({ servers: { twiggy: { type: 'http', url, headers } } }) },
      { name: 'OpenCode', location: 'opencode.json', text: json({ mcp: { servers: { twiggy: { type: 'remote', url, oauth: false, headers } } } }) },
    ],
    [
      { name: 'cURL', location: 'Terminal · Initialize connection', text: [
        `curl -sS "${url}"`,
        `  -H 'Authorization: ${token}'`,
        "  -H 'Content-Type: application/json'",
        "  -H 'Accept: application/json, text/event-stream'",
        `  --data '${JSON.stringify({
          jsonrpc: '2.0', id: 1, method: 'initialize',
          params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'curl', version: '1' } },
        })}'`,
      ].join(' \\' + '\n') },
    ],
  ] as const;
}

const steps = [
  { title: 'Start in 10 seconds', body: 'Try the demo or sign in. Review your city, diet, allergens, and budget cap in your profile.',
    links: [['/login', 'Sign in or try the demo'], ['/profile', 'Review profile']] },
  { title: 'Choose Genie or MCP', body: 'Order with Genie in English, Hinglish, or Live Voice Mode. To use an external assistant, create a bearer token and follow its setup instructions.',
    links: [['/chat', 'Open Genie'], ['/restaurants', 'Browse restaurants'], ['/tokens', 'Create a token']] },
  { title: 'Confirm and track live', body: 'Review the guarded cart and safety receipt. Confirm with the button or a spoken approval in Live Mode, then follow the live SSE tracker in chat.',
    links: [['/chat', 'Open chat']] },
];

export default function GettingStartedSection() {
  const [tab, setTab] = useState(0);
  const [client, setClient] = useState(0);
  const [feedback, setFeedback] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [url, setUrl] = useState('https://twiggy-aiopen.vercel.app/mcp');
  const group = clientGroups(url)[tab];
  const snippet = group[client];

  useEffect(() => {
    if (window.location.protocol === 'https:' || window.location.protocol === 'http:') {
      setUrl(new URL('/mcp', window.location.origin).href);
    }
    return () => clearTimeout(timer.current);
  }, []);

  async function copy() {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(snippet.text);
      setFeedback('Copied!');
    } catch {
      setFeedback('Select the snippet to copy it.');
    }
    timer.current = setTimeout(() => setFeedback(''), 2200);
  }

  function selectTab(index: number) {
    setTab(index);
    setClient(0);
    setFeedback('');
  }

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
        <aside className="gs-card" aria-label="MCP client setup">
          <h3>MCP client setup</h3>
          <p>Streamable HTTP</p>
          <div className="gs-tabs" role="tablist" aria-label="MCP clients">
            {tabs.map((label, index) => (
              <button type="button" key={label} role="tab" id={`gs-tab-${index}`} aria-selected={tab === index}
                aria-controls="gs-snippet" tabIndex={tab === index ? 0 : -1} onClick={() => selectTab(index)}
                onKeyDown={event => {
                  const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1 };
                  const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
                    : offsets[event.key] ? (index + offsets[event.key] + tabs.length) % tabs.length : -1;
                  if (next < 0) return;
                  event.preventDefault();
                  selectTab(next);
                  document.getElementById(`gs-tab-${next}`)?.focus();
                }}>{label}</button>
            ))}
          </div>
          <div role="tabpanel" id="gs-snippet" aria-labelledby={`gs-tab-${tab}`}>
            {group.length > 1 && <label className="gs-client">Client
              <select value={client} onChange={event => { setClient(Number(event.target.value)); setFeedback(''); }}>
                {group.map(({ name }, index) => <option key={name} value={index}>{name}</option>)}
              </select>
            </label>}
            <ol className="gs-instructions" aria-label={`${snippet.name} setup steps`}>
              {setupSteps[snippet.name].map((instruction, index) => <li key={index}>{instruction}</li>)}
            </ol>
            <div className="gs-toolbar">
              <span>{snippet.location}</span>
              <button type="button" onClick={() => void copy()}>Copy</button>
            </div>
            <pre tabIndex={0} aria-label={`${snippet.name} setup snippet`}><code>{snippet.text}</code></pre>
            <div className="gs-feedback" role="status">{feedback}</div>
          </div>
        </aside>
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
        .gs-links, .gs-tabs { display: flex; flex-wrap: wrap; gap: 8px; }
        .gs-tabs button, .gs-toolbar button { border: 1px solid var(--border); background: var(--surface-low); color: var(--ink); border-radius: var(--radius-md); padding: 7px 10px; font-size: 13px; }
        .gs-tabs [aria-selected="true"] { background: var(--primary-soft); color: var(--on-primary-soft); border-color: var(--primary); }
        .gs-links { gap: 8px 14px; font-size: 13px; line-height: 18px; }
        .gs-client, .gs-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-top: 14px; font-size: 13px; }
        .gs-client select { width: auto; max-width: 100%; min-height: 36px; padding-block: 4px; }
        .gs-instructions { margin: 14px 0 0; padding: 10px 12px 10px 32px; border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface-low); color: var(--ink-muted); font-size: 13px; line-height: 19px; }
        .gs-instructions li + li { margin-top: 4px; }
        .gs-instructions code { color: var(--ink); overflow-wrap: anywhere; }
        .gs-toolbar span { overflow-wrap: anywhere; color: var(--ink-muted); }
        #gs-snippet pre { margin: 8px 0 0; padding: 12px; max-width: 100%; overflow-x: auto; border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface-lowest); color: var(--ink); font-size: 12px; }
        .gs-feedback { min-height: 1.5em; margin-top: 4px; color: var(--ink-muted); font-size: 12px; }
        @media (max-width: 1023px) { #getting-started { padding-inline: var(--space-6); } }
        @media (max-width: 639px) { #getting-started { padding: 0 var(--space-4) var(--space-8); } }
      `}</style>
    </section>
  );
}
