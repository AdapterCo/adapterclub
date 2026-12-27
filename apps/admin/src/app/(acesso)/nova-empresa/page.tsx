'use client';
import { Button, Failure, SelectField, TextField } from '@club/ui';
import { api, useAction } from '@club/ui/client';
import { useRouter } from 'next/navigation';
import { SEGMENTS, TIMEZONES } from '@/lib/options';

export default function NewTenantPage() {
  const router = useRouter();
  const action = useAction();
  return (
    <form
      noValidate className="grid gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        const form = Object.fromEntries([...new FormData(e.currentTarget)].filter(([, v]) => v !== ''));
        void action.run(async () => {
          await api('POST', '/tenants', form);
          router.replace('/');
        });
      }}
    >
      <div>
        <h1>Dados da empresa</h1>
        <p className="mt-1 text-muted">Depois você personaliza o cartão e publica quando estiver pronto.</p>
      </div>
      <TextField label="Nome do estabelecimento" name="name" autoComplete="organization" required error={action.field('name')} />
      <SelectField label="Segmento" name="segment" required error={action.field('segment')}>
        {SEGMENTS.map((s) => <option key={s}>{s}</option>)}
      </SelectField>
      <TextField label="Nome da primeira unidade" name="unitName" required defaultValue="Matriz" error={action.field('unitName')} />
      <TextField label="Endereço da unidade (opcional)" name="unitAddress" error={action.field('unitAddress')} />
      <TextField label="Telefone de contato (opcional)" name="contactPhone" type="tel" autoComplete="tel" error={action.field('contactPhone')} />
      <SelectField label="Fuso horário" name="timezone" defaultValue="America/Sao_Paulo" error={action.field('timezone')}>
        {TIMEZONES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </SelectField>
      <Failure error={action.error} />
      <Button type="submit" busy={action.busy}>Criar empresa</Button>
    </form>
  );
}
