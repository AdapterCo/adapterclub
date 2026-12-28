'use client';
import type { Branding, Program } from '@club/contracts';
import { Button, Failure, Loading, Notice, PageHeader, Panel, StampCard, TextArea, TextField } from '@club/ui';
import { BrandIntro } from '@club/ui/brand';
import { api, useAction, useApi } from '@club/ui/client';
import { useState } from 'react';
import { Denied, useSession } from '@/lib/session';

const FIELDS = ['primaryColor', 'secondaryColor', 'headline', 'description', 'terms', 'privacyNotice'] as const;

function Editor({ initial, isDraft, program }: { initial: Branding; isDraft: boolean; program?: Extract<Program, { type: 'stamp' }> | undefined }) {
  const { active, reload } = useSession();
  const [form, setForm] = useState(initial);
  const [draft, setDraft] = useState(isDraft);
  const [saved, setSaved] = useState<string | null>(null);
  const action = useAction();
  const bind = (key: (typeof FIELDS)[number]) => ({
    value: form[key], error: action.field(key), onChange: (e: { target: { value: string } }) => { setForm({ ...form, [key]: e.target.value }); setSaved(null); setDraft(true); },
  });
  const save = () => api<Branding>('PATCH', '/tenant/branding', Object.fromEntries(FIELDS.map((k) => [k, form[k]])));
  const rules = (program?.published ?? program?.draft)?.rules;
  const target = rules?.target ?? 10;
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <Panel>
        <form className="grid gap-5" noValidate onSubmit={(e) => { e.preventDefault(); void action.run(async () => { await save(); setSaved('Rascunho salvo.'); }); }}>
          <TextField label="Logo (opcional)" type="file" accept="image/png,image/jpeg,image/webp" hint="PNG, JPEG ou WebP de até 2 MB." error={action.field('logo')} onChange={(e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            const data = new FormData();
            data.append('logo', file);
            void action.run(async () => {
              const { logoUrl } = await api<Branding>('POST', '/tenant/branding/logo', data);
              setForm((f) => ({ ...f, logoUrl }));
              setDraft(true);
              setSaved('Logo salva no rascunho.');
            });
          }} />
          <div className="grid gap-5 sm:grid-cols-2">
            <TextField label="Cor principal" type="color" className="p-1" hint="A cor do texto se ajusta para continuar legível." {...bind('primaryColor')} />
            <TextField label="Cor da recompensa" type="color" className="p-1" {...bind('secondaryColor')} />
          </div>
          <TextField label="Chamada" maxLength={80} {...bind('headline')} />
          <TextArea label="Descrição curta (opcional)" rows={2} maxLength={280} {...bind('description')} />
          <TextArea label="Termos do programa" rows={5} hint="O cliente aceita estes termos ao entrar. Revise com seu jurídico." {...bind('terms')} />
          <TextArea label="Aviso de privacidade" rows={5} hint="Explique quais dados usa e como o cliente pede exclusão." {...bind('privacyNotice')} />
          <Failure error={action.error} />
          {saved && <Notice tone="ok">{saved}</Notice>}
          <div className="flex flex-wrap gap-3">
            <Button busy={action.busy} disabled={!draft} onClick={() => void action.run(async () => {
              await save();
              await api('POST', '/tenant/branding/publish');
              setDraft(false);
              setSaved('Personalização publicada.');
              reload();
            })}>Publicar personalização</Button>
            <Button type="submit" tone="secondary" busy={action.busy}>Salvar rascunho</Button>
          </div>
        </form>
      </Panel>
      <div className="grid gap-4 lg:sticky lg:top-8">
        <h2>Como o cliente vê</h2>
        <div className="overflow-hidden rounded-2xl bg-wash px-4 pt-6 pb-4 ring-1 ring-line">
          <BrandIntro preview name={active.tenantName} branding={form} />
          <div className="relative -mt-18"><StampCard plain establishment={active.tenantName} programName={program?.name ?? 'Seu programa'} rewardName={(program?.published ?? program?.draft)?.rewardName ?? 'Sua recompensa'} logoUrl={form.logoUrl} primaryColor={form.primaryColor} secondaryColor={form.secondaryColor} target={target} progress={Math.min(3, target - 1)} /></div>
        </div>
        <details><summary className="min-h-11 py-2 font-medium">Termos do programa</summary><p className="whitespace-pre-line">{form.terms}</p></details>
        <details><summary className="min-h-11 py-2 font-medium">Aviso de privacidade</summary><p className="whitespace-pre-line">{form.privacyNotice}</p></details>
      </div>
    </div>
  );
}

export default function BrandingPage() {
  const { can } = useSession();
  const branding = useApi<{ draft: Branding | null; published: Branding | null }>('/tenant/branding');
  const programs = useApi<Program[]>('/tenant/programs');
  if (!can('tenant.manage')) return <Denied />;
  const error = branding.error ?? programs.error;
  return (
    <>
      <PageHeader title="Personalização">As mudanças só aparecem para os clientes depois de publicar.</PageHeader>
      <Failure error={error} />
      {(!branding.data || !programs.data) && !error && <Loading />}
      {branding.data && programs.data && <Editor initial={(branding.data.draft ?? branding.data.published)!} isDraft={Boolean(branding.data.draft)} program={programs.data.find((p) => p.type === 'stamp')} />}
    </>
  );
}
