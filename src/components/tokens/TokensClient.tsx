'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { rupees } from '@/components/chat/LiveCartPanel';
import styles from '@/components/account/account.module.css';

type Token = {
  id: string;
  label: string;
  spendLimit: number | null;
  createdAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
};
type Activity = {
  tokenId?: string | null;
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
  const [client, setClient] = useState(0);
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

  const snippets = clientSnippets(endpoint);
  const snippet = snippets[client];
  const tokenNames = new Map(data?.tokens.map(({ id, label }) => [id, label]));
  return (
    <section className={styles.page} aria-labelledby="tokens-title">
      <header className={styles.pageHeader}>
        <div>
          <h1 id="tokens-title">Connected assistants</h1>
          <p>Mint personal bearer tokens for your MCP clients.</p>
        </div>
        <button type="button" className={`${styles.endpoint} tabular-nums`} onClick={() => void copy(endpoint, 'MCP endpoint')}
          aria-label="Copy MCP endpoint URL" title={endpoint}>POST /mcp <span className={styles.copyIcon} aria-hidden="true" /></button>
      </header>
      {issued && <section className={styles.reveal} aria-labelledby="reveal-title">
        <h2 id="reveal-title">Copy your new token</h2>
        <p>Save it now. It won’t be shown again after you dismiss this banner or leave the page.</p>
        <div className={styles.revealBody}>
          <pre><code>{issued.token}</code></pre>
          <button className={styles.primary} type="button" onClick={() => void copy(issued.token, 'Token')}>Copy token</button>
          <button className={styles.quietButton} type="button" onClick={() => setIssued(null)}>Dismiss</button>
        </div>
      </section>}
      {error && <p role="alert" className={styles.error}>{error}</p>}
      <p role="status" className={styles.feedback}>{status}</p>
      <div className={styles.tokensGrid}>
        <section className={`${styles.card} ${styles.tokenCard}`} aria-labelledby="manage-title">
          <h2 id="manage-title">Mint and manage tokens</h2>
          <form onSubmit={create}>
            <fieldset className={styles.formFields} disabled={busy || !data}>
              <div className={styles.mintRow}>
                <label className={styles.field}>
                  <span className={styles.srOnly}>Token label</span>
                  <input name="label" required maxLength={60} placeholder="Token label (e.g. Claude Desktop)" />
                </label>
                <button className={styles.primary} type="submit" disabled={busy || !data}>Mint token</button>
              </div>
              <div className={styles.mintOptions}>
                <label className={styles.field}>Spend limit per order (₹)<input name="spendLimit" type="number" min={1} max={2147483647} step={1} placeholder="No limit" /></label>
                <label className={styles.field}>Expires in days<input name="expiresInDays" type="number" min={1} max={365} step={1} defaultValue={90} /></label>
              </div>
            </fieldset>
          </form>
          <div className={styles.tokenListHeading}>
            <h3>Your tokens</h3>
            <button className={styles.quietButton} type="button" disabled={busy}
              onClick={() => void run(() => refresh())}>Refresh tokens and activity</button>
          </div>
          {!data && !error && <p className={styles.meta} role="status">Loading tokens…</p>}
          {data?.tokens.length === 0 && <p className={styles.meta}>No tokens created yet.</p>}
          {data?.tokens.map((token) => {
            const expired = token.expiresAt !== null && Date.parse(token.expiresAt) <= Date.now();
            const state = token.revokedAt ? 'Revoked' : expired ? 'Expired' : 'Active';
            return <article key={token.id} className={styles.tokenRow} data-state={state}>
              <div>
                <h3>{token.label}</h3>
                <p className={`${styles.meta} tabular-nums`}>Created {token.createdAt ? visibleDate(token.createdAt) : 'Unknown'} · Expires {token.expiresAt ? visibleDate(token.expiresAt) : 'Never'}</p>
                <p className={`${styles.meta} tabular-nums`}>Spend limit · {token.spendLimit === null ? 'No limit' : rupees(token.spendLimit)}</p>
              </div>
              <div className={styles.tokenActions}>
                <span className={`${styles.state} tabular-nums`} data-state={state}>{state}</span>
                {!token.revokedAt && <button className={styles.secondary} type="button"
                  aria-label={`Revoke ${token.label}`} disabled={busy} onClick={() => void revoke(token)}>Revoke</button>}
              </div>
            </article>;
          })}
        </section>
        <section className={`${styles.card} ${styles.setup}`} aria-labelledby="setup-title">
          <h2 id="setup-title">Quick setup</h2>
          <div className={styles.setupTabs} role="group" aria-label="MCP client configuration">
            {snippets.map(({ name }, index) => <button type="button" key={name} aria-pressed={index === client} onClick={() => setClient(index)}>{name}</button>)}
          </div>
          <div className={styles.config}>
            <div className={styles.configHeader}>
              <code className={styles.meta}>{snippet.location}</code>
              <button type="button" className={styles.secondary} onClick={() => void copy(snippet.text, `${snippet.name} setup`)}>Copy config</button>
            </div>
            <pre><code>{snippet.text}</code></pre>
          </div>
          <p className={styles.meta}>Replace <code>&lt;YOUR_TOKEN&gt;</code> with your token. MCP calls use your saved safety profile.</p>
        </section>
      </div>
      <section className={`${styles.card} ${styles.audit}`}>
        <div className={styles.auditHeader}>
          <h2 id="recent-tool-activity">Audit log</h2>
          {data && <span className={`${styles.meta} tabular-nums`}>{data.recentActivity.length} recent calls</span>}
        </div>
        {data?.recentActivity.length === 0 && <p className={styles.meta}>No tool calls yet.</p>}
        {!!data?.recentActivity.length && <div className={styles.auditScroll} tabIndex={0} role="region" aria-labelledby="recent-tool-activity">
          <table className="tabular-nums" aria-labelledby="recent-tool-activity">
            <thead><tr>{['Timestamp', 'Token', 'Tool', 'Outcome', 'Reason code', 'Duration'].map((label) =>
              <th key={label} scope="col">{label}</th>)}</tr></thead>
            <tbody>{data.recentActivity.map((entry) => <tr key={entry.id}>
              <td><time dateTime={entry.at}>{visibleDate(entry.at)}</time></td>
              <td>{entry.tokenId ? tokenNames.get(entry.tokenId) ?? 'Unavailable' : '—'}</td>
              <td><code>{entry.tool}</code></td>
              <td><span className={styles.outcome} data-outcome={entry.outcome}>{entry.outcome}</span></td>
              <td>{entry.reasonCode ?? '—'}</td>
              <td>{entry.durationMs} ms</td>
            </tr>)}</tbody>
          </table>
        </div>}
      </section>
    </section>
  );
}
