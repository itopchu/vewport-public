import { useEffect, useState } from 'react';
import type { Screen } from '@vewport/shared-types';
import type { PlayerStatus } from '../engine';
import { env } from '../utils/env';

interface DebugOverlayProps {
  screen: Screen;
  status: PlayerStatus;
}

function formatUptime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const pad = (n: number): string => (n < 10 ? '0' + String(n) : String(n));
  return pad(hh) + ':' + pad(mm) + ':' + pad(ss);
}

export function DebugOverlay({ screen, status }: DebugOverlayProps): JSX.Element | null {
  const [visible, setVisible] = useState<boolean>(false);
  const [mountedAt] = useState<number>(() => Date.now());
  const [now, setNow] = useState<number>(() => Date.now());

  useEffect(() => {
    function handleKey(event: KeyboardEvent): void {
      if (event.ctrlKey && event.shiftKey && (event.key === 'D' || event.key === 'd')) {
        event.preventDefault();
        setVisible((v) => !v);
      }
    }
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('keydown', handleKey);
    };
  }, []);

  useEffect(() => {
    if (!visible) return;
    const interval = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      window.clearInterval(interval);
    };
  }, [visible]);

  if (!visible) return null;

  const uptimeSeconds = (now - mountedAt) / 1000;

  return (
    <div
      style={{
        position: 'fixed',
        bottom: '1rem',
        right: '1rem',
        zIndex: 999,
        padding: '0.75rem 1rem',
        background: 'rgba(0, 0, 0, 0.8)',
        color: '#d4d4d8',
        fontFamily: 'ui-monospace, Menlo, Consolas, monospace',
        fontSize: '0.75rem',
        lineHeight: 1.6,
        borderRadius: '0.5rem',
        border: '1px solid rgba(255, 255, 255, 0.1)',
        minWidth: '240px',
        pointerEvents: 'none',
      }}
    >
      <div style={{ color: '#a1a1aa', marginBottom: '0.25rem' }}>Vewport Player</div>
      <div>
        <span style={{ color: '#71717a' }}>name:</span> {screen.name}
      </div>
      <div>
        <span style={{ color: '#71717a' }}>id:</span> {screen.id}
      </div>
      <div>
        <span style={{ color: '#71717a' }}>ws:</span> {status}
      </div>
      <div>
        <span style={{ color: '#71717a' }}>up:</span> {formatUptime(uptimeSeconds)}
      </div>
      <div>
        <span style={{ color: '#71717a' }}>v:</span> {env.appVersion}
      </div>
    </div>
  );
}
