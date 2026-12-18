import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';

type ToastTone = 'success' | 'error' | 'info';

interface Toast {
  id: number;
  tone: ToastTone;
  title: string;
  detail?: string;
}

interface ToastApi {
  push: (tone: ToastTone, title: string, detail?: string) => void;
}

const ToastCtx = createContext<ToastApi | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const counter = useRef(0);

  const push = useCallback((tone: ToastTone, title: string, detail?: string) => {
    counter.current += 1;
    const id = counter.current;
    setToasts((current) => [...current.slice(-3), { id, tone, title, detail }]);
    setTimeout(() => setToasts((current) => current.filter((t) => t.id !== id)), tone === 'error' ? 7000 : 4500);
  }, []);

  const value = useMemo(() => ({ push }), [push]);

  return (
    <ToastCtx.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed inset-x-3 bottom-20 z-50 flex flex-col items-center gap-2 sm:inset-x-auto sm:right-4 sm:top-16 sm:bottom-auto sm:items-end">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={`rise pointer-events-auto w-full max-w-sm rounded-xl border bg-white px-3.5 py-2.5 shadow-lg ${
              toast.tone === 'error' ? 'border-neg/30' : toast.tone === 'success' ? 'border-pos/30' : 'border-ink-200'
            }`}
          >
            <div className="flex items-start gap-2">
              <span
                className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${
                  toast.tone === 'error' ? 'bg-neg' : toast.tone === 'success' ? 'bg-pos' : 'bg-ink-400'
                }`}
              />
              <div className="min-w-0">
                <p className="text-[13px] font-medium text-ink-900">{toast.title}</p>
                {toast.detail ? <p className="mt-0.5 break-words text-[12px] leading-snug text-ink-500">{toast.detail}</p> : null}
              </div>
            </div>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastCtx);
  if (!ctx) throw new Error('useToast must be used inside ToastProvider');
  return ctx;
}
