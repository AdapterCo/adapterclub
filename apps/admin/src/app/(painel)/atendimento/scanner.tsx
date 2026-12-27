'use client';
import { Notice } from '@club/ui';
import jsQR from 'jsqr';
import { useEffect, useRef, useState } from 'react';

/** Lê o código do cartão pela câmera. A imagem é processada no aparelho e não é enviada. */
export function Scanner({ onCode }: { onCode: (code: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const callback = useRef(onCode);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => { callback.current = onCode; });

  useEffect(() => {
    let stream: MediaStream | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let live = true;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { willReadFrequently: true });

    const read = () => {
      const el = video.current;
      if (!live || !el || !context) return;
      if (el.videoWidth) {
        const scale = Math.min(1, 640 / el.videoWidth);
        canvas.width = el.videoWidth * scale;
        canvas.height = el.videoHeight * scale;
        context.drawImage(el, 0, 0, canvas.width, canvas.height);
        const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
        const text = jsQR(data, width, height, { inversionAttempts: 'dontInvert' })?.data;
        if (text?.startsWith('ACLUB:')) return callback.current(text);
        if (text) setProblem('Este não é o código do cartão. Peça ao cliente para tocar em "Mostrar código".');
      }
      timer = setTimeout(read, 180);
    };

    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (!live) return stream.getTracks().forEach((t) => t.stop());
        video.current!.srcObject = stream;
        await video.current!.play();
        read();
      } catch {
        if (live) setProblem('Não foi possível abrir a câmera. Libere a permissão no navegador ou digite o código.');
      }
    })();
    return () => {
      live = false;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  return (
    <div className="grid gap-3">
      {problem && <Notice tone="warn">{problem}</Notice>}
      <video ref={video} muted playsInline aria-label="Imagem da câmera" className="aspect-square w-full rounded-xl bg-ink object-cover" />
    </div>
  );
}
