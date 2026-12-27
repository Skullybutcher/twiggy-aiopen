'use client';

import styles from './chat.module.css';

export interface ChatTrace {
  id: string;
  tool: string;
  status: 'running' | 'ok' | 'blocked' | 'error';
  durationMs?: number;
  summary?: string;
  reasonCode?: string;
}

export default function ToolTraceList({ trace, live = false }: { trace: ChatTrace[]; live?: boolean }) {
  if (!trace.length) return null;
  const running = trace.filter((entry) => entry.status === 'running');
  const elapsed = trace.reduce((total, entry) => total + (entry.durationMs ?? 0), 0);

  return (
    <>
      {live && running.length > 0 && <ul className={styles.traceList} aria-label="Tool progress" role="status">
        {running.map((entry) => <li key={entry.id} className={styles.tracePill}>
          <span className={styles.traceStatus} data-status="running" />{entry.summary ?? entry.tool}
        </li>)}
      </ul>}
      <details className={styles.trace}>
      <summary>Tool trace <span className="tabular-nums">{trace.length} {trace.length === 1 ? 'tool' : 'tools'} · {elapsed} ms</span></summary>
      <ul className={`${styles.traceList} tabular-nums`} aria-label="Tool calls">
        {trace.map((entry) => (
          <li key={entry.id} className={styles.tracePill}>
            <code>{entry.tool}</code>
            <span className={styles.traceStatus} data-status={entry.status}>
              <span className={styles.srOnly}>{entry.status}</span>
            </span>
            {entry.durationMs !== undefined && <span>{entry.durationMs} ms</span>}
            {entry.reasonCode && <code className={styles.traceReason}>{entry.reasonCode}</code>}
            {entry.summary && <span>{entry.summary}</span>}
          </li>
        ))}
      </ul>
      </details>
    </>
  );
}
