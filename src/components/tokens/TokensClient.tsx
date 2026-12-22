'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { rupees } from '@/components/chat/LiveCartPanel';

type Token = {
  id: string;
  label: string;
  spendLimit: number | null;
  createdAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
};
type Activity = {
  id: string;
  at: string;
  tool: string;
  outcome: string;
  reasonCode: string | null;
  durationMs: number;
};
type TokenData = { tokens: Token[]; recentActivity: Activity[] };
const productionEndpoint = 'https://twiggy-aiopen.vercel.app/mcp';
const dateFormat = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });
const visibleDate = (value: string) => `${dateFormat.format(new Date(value))} IST`;
const codeStyle = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', padding: 12, background: 'var(--bg)', borderRadius: 8 } as const;
const cellStyle = { padding: '10px 14px', textAlign: 'start', borderBottom: '1px solid var(--line)' } as const;
const badgeStyle = (color: string) => ({ display: 'inline-block', border: '1px solid var(--line)', borderRadius: 18, padding: '2px 9px', color });

function clientSnippets(endpoint: string) {
  const config = (settings: object) => JSON.stringify({ mcpServers: { twiggy: settings } }, null, 2);
  return [
    {
      name: 'Cursor', location: '.cursor/mcp.json',
      text: config({ url: endpoint, headers: { Authorization: 'Bearer <YOUR_TOKEN>' } }),
    },
    {
      name: 'Claude Desktop', location: 'claude_desktop_config.json',
      text: config({
        command: 'npx',
        args: ['-y', 'mcp-remote', endpoint, '--transport', 'http-only', '--header', 'Authorization:${TWIGGY_AUTH_HEADER}', '--no-oauth'],
        env: { TWIGGY_AUTH_HEADER: 'Bearer <YOUR_TOKEN>' },
      }),
    },
    {
      name: 'MCP Inspector', location: 'Terminal',
      text: `npx -y @modelcontextprotocol/inspector --cli "${endpoint}" --transport http --method tools/list --header "Authorization: Bearer <YOUR_TOKEN>"`,
    },
  ];
}

async function tokenResponse<T>(response: Response, fallback: string): Promise<T> {
  const body = await response.json().catch(() => null);
  if (response.status === 401) {
    window.location.assign('/login');
    throw new Error('Your session has expired.');
  }
  if (!response.ok || !body) throw new Error(typeof body?.error === 'string' ? body.error : fallback);
  return body as T;
}

export default function TokensClient() {
  const [data, setData] = useState<TokenData | null>(null);
  const [endpoint, setEndpoint] = useState(productionEndpoint);
  const [issued, setIssued] = useState<{ token: string; tokenId: string } | null>(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const activeOperation = useRef(false);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const response = await fetch('/api/tokens', { cache: 'no-store', signal });
    const next = await tokenResponse<TokenData>(response, 'Couldn’t load tokens and activity.');
    if (!signal?.aborted) setData(next);
  }, []);

  useEffect(() => {
    setEndpoint(`${window.location.origin}/mcp`);
    const controller = new AbortController();
    void refresh(controller.signal).catch(() => {
      if (!controller.signal.aborted) setError('Couldn’t load tokens and activity. Please refresh the page.');
    });
    const restore = (event: PageTransitionEvent) => { if (event.persisted) setIssued(null); };
    window.addEventListener('pageshow', restore);
    return () => { controller.abort(); window.removeEventListener('pageshow', restore); };
  }, [refresh]);

  async function run(operation: () => Promise<void>) {
    if (activeOperation.current) return;
    activeOperation.current = true;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      await operation();
    } catch (cause) {
      setError(cause instanceof Error && cause.name !== 'TypeError' ? cause.message : 'Connection interrupted. Refresh the list to check the result.');
    } finally {
      activeOperation.current = false;
      setBusy(false);
    }
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const label = String(values.get('label') ?? '').trim();
    const limit = values.get('spendLimit');
    const days = values.get('expiresInDays');
    if (!label) { setError('Enter a label for this token.'); return; }
    await run(async () => {
      const response = await fetch('/api/tokens', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label, spendLimit: limit ? Number(limit) : null, expiresInDays: days ? Number(days) : 90 }),
      });
      const created = await tokenResponse<{ token: string; tokenId: string }>(response, 'Couldn’t create the token.');
      setIssued({ token: created.token, tokenId: created.tokenId });
      form.reset();
      await refresh();
    });
  }

  async function revoke(token: Token) {
    await run(async () => {
      const response = await fetch(`/api/tokens?id=${encodeURIComponent(token.id)}`, { method: 'DELETE' });
      await tokenResponse<{ revoked: true }>(response, 'Couldn’t revoke the token.');
      if (issued?.tokenId === token.id) setIssued(null);
      setStatus(`${token.label} revoked.`);
      setData((previous) => previous && {
        ...previous, tokens: previous.tokens.map((entry) => entry.id === token.id ? { ...entry, revokedAt: new Date().toISOString() } : entry),
      });
      await refresh();
    });
  }

  async function copy(value: string, label: string) {
    setError('');
    setStatus('');
    try {
      await navigator.clipboard.writeText(value);
      setStatus(`${label} copied.`);
    } catch { setError('Clipboard access is unavailable. Select the text and copy it manually.'); }
  }

  return <section style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 20 }}>
    <header><h1 style={{ marginBottom: 8 }}>Connected Assistants</h1><p className="lead">Create and manage access tokens for your MCP clients.</p></header>
    <form className="form-panel" onSubmit={create}>
      <h2>Create a token</h2>
      <fieldset className="form-grid" disabled={busy || !data} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <label className="field">Label<input name="label" required maxLength={60} placeholder="e.g. Claude Desktop" /></label>
        <label className="field">Spend limit per order (₹)<input name="spendLimit" type="number" min={1} max={2147483647} step={1} placeholder="No limit" /></label>
        <label className="field">Expires in days<input name="expiresInDays" type="number" min={1} max={365} step={1} defaultValue={90} /></label>
      </fieldset>
      <button className="button" disabled={busy || !data}>Create token</button>
    </form>
    {issued && <section className="notice" aria-label="New token" style={{ margin: 0 }}>
      <h2>Copy your new token</h2>
      <p>Save it now. It won’t be shown again after you dismiss this banner or leave the page.</p>
      <pre style={codeStyle}><code>{issued.token}</code></pre>
      <div className="form-actions">
        <button className="button" type="button" onClick={() => void copy(issued.token, 'Token')}>Copy token</button>
        <button className="button secondary" type="button" onClick={() => setIssued(null)}>Dismiss</button>
      </div>
    </section>}
    {error && <p role="alert" className="notice error" style={{ margin: 0 }}>{error}</p>}
    {status && <p role="status" className="notice" style={{ margin: 0 }}>{status}</p>}
    <section className="form-panel">
      <div className="form-actions">
        <h2>Your tokens</h2>
        <button className="button secondary" type="button" disabled={busy} onClick={() => void run(() => refresh())}>Refresh tokens and activity</button>
      </div>
      {!data && !error && <p role="status">Loading tokens…</p>}
      {data?.tokens.length === 0 && <p>No tokens created yet.</p>}
      {data?.tokens.map((token) => {
        const expired = token.expiresAt !== null && Date.parse(token.expiresAt) <= Date.now();
        const state = token.revokedAt ? 'Revoked' : expired ? 'Expired' : 'Active';
        return <article key={token.id} style={{ borderTop: '1px solid var(--line)', marginTop: 12, paddingTop: 12, overflowWrap: 'anywhere' }}>
          <div className="form-actions"><h3 style={{ margin: 0 }}>{token.label}</h3>
            <span style={badgeStyle(state === 'Active' ? 'var(--accent)' : '#ffe1a1')}>{state}</span>
          </div>
          <p>Spend limit {token.spendLimit === null ? 'No limit' : rupees(token.spendLimit)}</p>
          <p className="hint">Created {token.createdAt ? visibleDate(token.createdAt) : 'Unknown'} · Expires {token.expiresAt ? visibleDate(token.expiresAt) : 'Never'}</p>
          {!token.revokedAt && <button className="button secondary" type="button" style={{ marginTop: 10 }}
            aria-label={`Revoke ${token.label}`} disabled={busy} onClick={() => void revoke(token)}>Revoke</button>}
        </article>;
      })}
    </section>
    <section className="form-panel">
      <h2>MCP client setup</h2>
      <p>Replace <code>&lt;YOUR_TOKEN&gt;</code> with your token in the client setup you use.</p>
      {clientSnippets(endpoint).map(({ name, location, text }) => <details key={name} style={{ marginBlock: 14 }}>
        <summary>{name}</summary>
        <p className="hint">{location}</p>
        <pre style={codeStyle}><code>{text}</code></pre>
        <button type="button" className="button secondary" onClick={() => void copy(text, `${name} setup`)}>Copy {name} setup</button>
      </details>)}
    </section>
    <section className="form-panel" style={{ minWidth: 0 }}>
      <h2 id="recent-tool-activity">Recent tool activity</h2>
      {data?.recentActivity.length === 0 && <p>No tool calls yet.</p>}
      {!!data?.recentActivity.length && <div style={{ overflowX: 'auto' }} tabIndex={0} role="region" aria-labelledby="recent-tool-activity">
        <table style={{ width: '100%', borderCollapse: 'collapse' }} aria-labelledby="recent-tool-activity">
          <thead><tr>{['Timestamp', 'Tool', 'Outcome', 'Reason code', 'Duration'].map((label) =>
            <th key={label} scope="col" style={cellStyle}>{label}</th>)}</tr></thead>
          <tbody>{data.recentActivity.map((entry) => <tr key={entry.id}>
            <td style={cellStyle}><time dateTime={entry.at}>{visibleDate(entry.at)}</time></td>
            <td style={cellStyle}><code>{entry.tool}</code></td>
            <td style={cellStyle}><span style={badgeStyle(entry.outcome === 'ok' ? 'var(--accent)' : '#ffe1a1')}>{entry.outcome}</span></td>
            <td style={cellStyle}>{entry.reasonCode ?? '—'}</td>
            <td style={cellStyle}>{entry.durationMs} ms</td>
          </tr>)}</tbody>
        </table>
      </div>}
    </section>
  </section>;
}
