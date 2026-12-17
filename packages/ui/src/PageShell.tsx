import type { ReactNode } from 'react';

export interface PageShellProps {
  /** Product name as the build reports it, e.g. "Downloader Extension Dev". */
  appName: string;
  title: string;
  children?: ReactNode;
  className?: string;
}

/** Frame shared by every extension page (popup, manager, options). */
export function PageShell({ appName, title, children, className = '' }: PageShellProps) {
  return (
    <div className={`vg-ground flex min-h-full flex-col text-foreground ${className}`}>
      <header className="flex items-center justify-between border-b border-border bg-card px-4 py-3">
        <span className="font-semibold">{appName}</span>
        <h1 className="m-0 text-sm font-medium text-muted-foreground">{title}</h1>
      </header>
      <main className="flex-1 p-4">{children}</main>
    </div>
  );
}
