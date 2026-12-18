import { useEffect, type ReactNode } from 'react';

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <section className={`card ${className}`}>{children}</section>;
}

export function CardHeader({ title, subtitle, action }: { title: string; subtitle?: string; action?: ReactNode }) {
  return (
    <header className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
      <div className="min-w-0">
        <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-ink-900">{title}</h2>
        {subtitle ? <p className="mt-0.5 truncate text-[11.5px] text-ink-400">{subtitle}</p> : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </header>
  );
}

/** A single number. Kept sparse on purpose: one label, one big figure, one quiet sub-line. */
export function Metric({
  label,
  value,
  sub,
  tone = 'flat',
  hint,
  size = 'md',
  className = '',
}: {
  label: string;
  value: string;
  sub?: ReactNode;
  tone?: 'pos' | 'neg' | 'flat';
  hint?: string;
  size?: 'md' | 'lg';
  className?: string;
}) {
  const toneClass = tone === 'pos' ? 'text-pos' : tone === 'neg' ? 'text-neg' : 'text-ink-900';
  const valueClass = size === 'lg' ? 'text-[26px] sm:text-[32px]' : 'text-[19px] sm:text-[21px]';
  return (
    <div className={`card px-4 py-3.5 ${className}`} title={hint}>
      <p className="label">{label}</p>
      <p className={`mt-1.5 truncate font-semibold leading-tight tabular-nums tracking-[-0.02em] ${valueClass} ${toneClass}`}>{value}</p>
      {sub ? <p className="mt-1 truncate text-[11.5px] text-ink-500">{sub}</p> : null}
    </div>
  );
}

export function Chip({
  children,
  tone = 'neutral',
  className = '',
}: {
  children: ReactNode;
  tone?: 'neutral' | 'pos' | 'neg' | 'warn' | 'dark';
  className?: string;
}) {
  const tones: Record<string, string> = {
    neutral: 'bg-ink-100 text-ink-700',
    pos: 'bg-pos/10 text-pos',
    neg: 'bg-neg/10 text-neg',
    warn: 'bg-amber-50 text-amber-700',
    dark: 'bg-ink-900 text-white',
  };
  return <span className={`chip ${tones[tone]} ${className}`}>{children}</span>;
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  className = '',
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div className={`inline-flex rounded-lg bg-ink-100 p-0.5 ${className}`}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          onClick={() => onChange(option.value)}
          className={`rounded-[7px] px-3 py-1 text-[12.5px] font-medium transition-colors ${
            value === option.value ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-500 hover:text-ink-700'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Modal({
  open,
  onClose,
  title,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previous;
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-ink-900/25 p-0 sm:items-center sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="rise w-full max-w-md rounded-t-2xl border border-ink-200 bg-white shadow-2xl sm:rounded-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3">
          <h3 className="text-[14px] font-semibold text-ink-900">{title}</h3>
          <button type="button" onClick={onClose} className="rounded-md p-1 text-ink-400 hover:bg-ink-100 hover:text-ink-700" aria-label="Close">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
              <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
            </svg>
          </button>
        </div>
        <div className="max-h-[70vh] overflow-y-auto px-4 pb-3 scroll-thin">{children}</div>
        {footer ? <div className="border-t border-ink-100 px-4 py-3">{footer}</div> : null}
      </div>
    </div>
  );
}

export function EmptyState({ title, detail, action }: { title: string; detail?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-1 px-4 py-12 text-center">
      <div className="mb-1.5 flex h-10 w-10 items-center justify-center rounded-full bg-ink-100">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="#8b95a1" strokeWidth="1.5">
          <rect x="2.5" y="3.5" width="11" height="9" rx="1.5" />
          <path d="M5 7h6M5 10h3" />
        </svg>
      </div>
      <p className="text-[13.5px] font-medium text-ink-800">{title}</p>
      {detail ? <p className="max-w-sm text-[12px] leading-snug text-ink-500">{detail}</p> : null}
      {action ? <div className="mt-3">{action}</div> : null}
    </div>
  );
}

export function Spinner({ className = '' }: { className?: string }) {
  return (
    <svg className={`h-4 w-4 animate-spin text-ink-400 ${className}`} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

export function ErrorNote({ children, onRetry }: { children: ReactNode; onRetry?: () => void }) {
  return (
    <div className="flex items-start gap-2 rounded-lg border border-neg/20 bg-neg/[0.04] px-3 py-2">
      <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-neg" />
      <p className="flex-1 text-[12px] leading-snug text-ink-700">{children}</p>
      {onRetry ? (
        <button type="button" onClick={onRetry} className="shrink-0 text-[12px] font-medium text-ink-900 underline underline-offset-2">
          Retry
        </button>
      ) : null}
    </div>
  );
}

export function Progress({ value, tone = 'dark' }: { value: number; tone?: 'dark' | 'pos' | 'neg' }) {
  const pct = Math.max(0, Math.min(1, value)) * 100;
  const color = tone === 'pos' ? 'bg-pos' : tone === 'neg' ? 'bg-neg' : 'bg-ink-900';
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-ink-100">
      <div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

export function Skeleton({ className = '' }: { className?: string }) {
  return <div className={`animate-pulse rounded-md bg-ink-100 ${className}`} />;
}

export function KeyValue({ label, value, tone = '' }: { label: string; value: ReactNode; tone?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1">
      <span className="text-[12.5px] text-ink-500">{label}</span>
      <span className={`text-[13px] font-medium tabular-nums ${tone || 'text-ink-900'}`}>{value}</span>
    </div>
  );
}
