'use client';

import { useState } from 'react';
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
  const [open, setOpen] = useState(live);
  if (!trace.length) return null;

  return (
    <details className={styles.trace} open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>MCP tool trace <span className="tabular-nums">{trace.length}</span></summary>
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
  );
}
