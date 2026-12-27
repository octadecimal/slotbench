import type { ReactNode } from 'react';
import { Brand } from '../BrandMark.tsx';

export function Frame({ status, children }: { status?: ReactNode; children: ReactNode }) {
  return <main className="ember scenaria">
    <header className="app-bar">
      <Brand />
      <div className="app-status">{status}</div>
    </header>
    {children}
  </main>;
}
