'use client';
import { useEffect, useSyncExternalStore } from 'react';

const subscribe = (notify: () => void) => {
  window.addEventListener('online', notify);
  window.addEventListener('offline', notify);
  return () => { window.removeEventListener('online', notify); window.removeEventListener('offline', notify); };
};

/** Sem rede, trocar de tela levaria à página de erro do navegador e apagaria o que está aberto. Aqui o link espera. */
export function OfflineNotice({ message = 'Sem conexão. Esta tela continua aberta, e os links voltam a funcionar com a internet.' }: { message?: string }) {
  const online = useSyncExternalStore(subscribe, () => navigator.onLine, () => true);
  useEffect(() => {
    if (online) return;
    const hold = (e: MouseEvent) => {
      const link = (e.target as Element | null)?.closest?.('a[href]');
      if (link && !link.getAttribute('href')!.startsWith('#')) { e.preventDefault(); e.stopPropagation(); }
    };
    document.addEventListener('click', hold, true);
    return () => document.removeEventListener('click', hold, true);
  }, [online]);
  return (
    <div role="status" className="fixed inset-x-4 bottom-4 z-20 mx-auto max-w-md">
      {!online && <p className="rounded-xl bg-ink p-4 text-center font-medium text-white">{message}</p>}
    </div>
  );
}
