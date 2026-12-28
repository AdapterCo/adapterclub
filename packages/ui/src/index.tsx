'use client';
import { type ButtonHTMLAttributes, type ComponentProps, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes, useEffect, useId, useRef } from 'react';
import type { ApiFailure } from './client.ts';

export { OfflineNotice } from './offline.tsx';
export { StampRow, StoreCard } from './stamp-card.tsx';

const TONES = {
  primary: 'bg-pad text-white hover:bg-pad-deep',
  secondary: 'bg-paper text-ink ring-1 ring-inset ring-field hover:bg-pad-soft',
  dark: 'bg-ink text-white hover:bg-ink/85',
  gold: 'bg-gold text-ink hover:brightness-95',
  danger: 'bg-paper text-danger ring-1 ring-inset ring-danger hover:bg-danger-soft',
};
export const buttonClass = (tone: keyof typeof TONES = 'primary') =>
  `inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-4 py-2 text-center font-semibold disabled:cursor-not-allowed disabled:opacity-60 ${TONES[tone]}`;

export function Button({ tone, busy, className = '', children, disabled, type = 'button', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: keyof typeof TONES; busy?: boolean }) {
  return (
    <button type={type} disabled={disabled || busy} aria-busy={busy || undefined} className={`${buttonClass(tone)} ${className}`} {...rest}>
      {children}
    </button>
  );
}

type FieldProps = { label: string; hint?: ReactNode; error?: string | undefined };
const control = (error?: string) =>
  `block w-full min-h-11 rounded-lg border bg-paper px-3 py-2 text-base text-ink placeholder:text-muted ${error ? 'border-2 border-danger' : 'border-field'}`;

function Field({ label, hint, error, children }: FieldProps & { children: (ids: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: true }) => ReactNode }) {
  const id = useId();
  const described = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ');
  return (
    <div>
      <label htmlFor={id} className="mb-1 block font-medium">{label}</label>
      {children({ id, ...(described && { 'aria-describedby': described }), ...(error && { 'aria-invalid': true as const }) })}
      {hint && <p id={`${id}-hint`} className="mt-1 text-sm text-muted">{hint}</p>}
      {error && <p id={`${id}-error`} className="mt-1 text-sm font-medium text-danger">{error}</p>}
    </div>
  );
}
export const TextField = ({ label, hint, error, className = '', ...rest }: FieldProps & ComponentProps<'input'>) => (
  <Field label={label} hint={hint} error={error}>{(ids) => <input {...ids} className={`${control(error)} ${className}`} {...rest} />}</Field>
);
export const TextArea = ({ label, hint, error, className = '', ...rest }: FieldProps & TextareaHTMLAttributes<HTMLTextAreaElement>) => (
  <Field label={label} hint={hint} error={error}>{(ids) => <textarea rows={4} {...ids} className={`${control(error)} ${className}`} {...rest} />}</Field>
);
export const SelectField = ({ label, hint, error, children, ...rest }: FieldProps & SelectHTMLAttributes<HTMLSelectElement>) => (
  <Field label={label} hint={hint} error={error}>{(ids) => <select {...ids} className={control(error)} {...rest}>{children}</select>}</Field>
);

export function Checkbox({ label, hint, error, ...rest }: FieldProps & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="flex min-h-11 items-start gap-3 py-2">
        <input id={id} type="checkbox" className="mt-0.5 size-5 shrink-0 accent-pad" aria-describedby={hint || error ? `${id}-note` : undefined} {...rest} />
        <span>{label}</span>
      </label>
      {(hint || error) && <p id={`${id}-note`} className={`pl-8 text-sm ${error ? 'font-medium text-danger' : 'text-muted'}`}>{error ?? hint}</p>}
    </div>
  );
}

const NOTICE = { info: 'bg-pad-soft text-ink', ok: 'bg-ok-soft text-ok', warn: 'bg-warn-soft text-warn', danger: 'bg-danger-soft text-danger' };
export const Notice = ({ tone = 'info', children }: { tone?: keyof typeof NOTICE; children: ReactNode }) => (
  <div role={tone === 'danger' ? 'alert' : 'status'} className={`rounded-lg px-4 py-3 font-medium ${NOTICE[tone]}`}>{children}</div>
);
export const Failure = ({ error, retry }: { error: ApiFailure | null; retry?: () => void }) =>
  error && (
    <Notice tone="danger">
      {error.message}
      {retry && <button type="button" onClick={retry} className="ml-2 underline underline-offset-2">Tentar de novo</button>}
    </Notice>
  );
export const Loading = ({ label = 'Carregando' }: { label?: string }) => <p role="status" className="py-8 text-center text-muted">{label}…</p>;

const BADGE = { neutral: 'bg-wash text-muted', ok: 'bg-ok-soft text-ok', warn: 'bg-warn-soft text-warn', danger: 'bg-danger-soft text-danger' };
export const Badge = ({ tone = 'neutral', children }: { tone?: keyof typeof BADGE; children: ReactNode }) => (
  <span className={`inline-block rounded px-2 py-0.5 text-sm font-medium ${BADGE[tone]}`}>{children}</span>
);

export const Panel = ({ title, action, children }: { title?: string; action?: ReactNode; children: ReactNode }) => (
  <section className="border-t-2 border-ink pt-4 pb-3">
    {(title || action) && (
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        {title && <h2>{title}</h2>}
        {action}
      </div>
    )}
    {children}
  </section>
);
export const PageHeader = ({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) => (
  <div className="mb-7 flex flex-wrap items-end justify-between gap-4">
    <div className="max-w-prose">
      <h1>{title}</h1>
      {children && <p className="mt-2 text-muted">{children}</p>}
    </div>
    {action}
  </div>
);

/** <dialog> nativo: foco preso, Esc e devolução do foco são do navegador. */
export function Dialog({ title, open, onClose, children }: { title: string; open: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const el = ref.current;
    if (open && !el?.open) el?.showModal();
    if (!open && el?.open) el.close();
  }, [open]);
  return (
    <dialog ref={ref} aria-labelledby={id} onClose={onClose} className="m-auto w-[min(32rem,calc(100vw-2rem))] scroll-pb-28 rounded-2xl bg-paper p-6 text-ink has-data-actions:pb-0 backdrop:bg-ink/60 max-sm:mb-0 max-sm:w-full max-sm:max-w-full max-sm:rounded-b-none">
      {open && (
        <>
          <div className="mb-4 flex items-start justify-between gap-4">
            <h2 id={id}>{title}</h2>
            <button type="button" onClick={onClose} aria-label="Fechar" className="-m-2 grid size-11 place-items-center rounded-lg text-2xl leading-none hover:bg-wash">×</button>
          </div>
          {children}
        </>
      )}
    </dialog>
  );
}

/** Rodapé da janela: fica à vista enquanto o conteúdo rola. */
export const DialogActions = ({ children }: { children: ReactNode }) => (
  <div data-actions className="sticky bottom-0 -mx-6 grid gap-3 border-t border-line bg-paper px-6 py-4">{children}</div>
);

/** SVG gerado pela API a partir de URL ou código, nunca de texto do usuário. */
export const QrImage = ({ svg, label }: { svg: string; label: string }) => (
  <img src={`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`} alt={label} className="mx-auto aspect-square w-full max-w-64" />
);

/** Área que rola para os lados. Recebe foco para também rolar pelas setas do teclado. */
export const ScrollArea = ({ label, children }: { label: string; children: ReactNode }) => (
  // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- sem foco, o teclado não alcança as colunas escondidas
  <div className="overflow-x-auto" role="region" aria-label={label} tabIndex={0}>{children}</div>
);
