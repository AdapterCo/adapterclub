'use client';
import { useEffect, useState } from 'react';

/** O navegador pode não avisar que a rede voltou, ou se enganar ao dizer que ela caiu. Por isso, enquanto está fora, tenta o servidor. */
function useOnline() {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const wait = () => {
      clearTimeout(timer);
      if (stopped) return;
      setOnline(false);
      timer = setTimeout(() => void check(), 3000);
    };
    const check = async () => {
      const reachable = navigator.onLine || await fetch('/icon.svg', { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false);
      if (!reachable) return wait();
      clearTimeout(timer);
      if (!stopped) setOnline(true);
    };
    const back = () => void check();
    window.addEventListener('online', back);
    window.addEventListener('offline', wait);
    if (!navigator.onLine) back();
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener('online', back);
      window.removeEventListener('offline', wait);
    };
  }, []);
  return online;
}

/** Sem rede, trocar de tela levaria à página de erro do navegador e apagaria o que está aberto. Aqui o link espera. */
export function OfflineNotice({ message = 'Sem conexão. Esta tela continua aberta, e os links voltam a funcionar com a internet.' }: { message?: string }) {
  const online = useOnline();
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
