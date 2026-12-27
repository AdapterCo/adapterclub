'use client';
import { Button, Notice, TextField } from '@club/ui';
import { type ReactNode, useState } from 'react';

/** Mostrado uma única vez: o servidor não consegue devolver de novo. */
export function Secret({ label, value, onDone, children }: { label: string; value: string; onDone: () => void; children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="grid gap-4">
      <Notice tone="warn">Não será mostrada de novo. Se perder, gere outra. {children}</Notice>
      <TextField label={label} readOnly value={value} onFocus={(e) => e.target.select()} />
      <div className="flex flex-wrap gap-3">
        <Button tone="secondary" onClick={() => void navigator.clipboard.writeText(value).then(() => setCopied(true), () => undefined)}>{copied ? 'Copiada' : 'Copiar'}</Button>
        <Button onClick={onDone}>Já guardei</Button>
      </div>
    </div>
  );
}
