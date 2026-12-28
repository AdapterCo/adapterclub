'use client';
import { effectivePermissions, type Member, type Permission, PERMISSIONS, type Role, ROLE_PERMISSIONS, ROLES, type Unit } from '@club/contracts';
import { Badge, Button, Checkbox, Dialog, Failure, Loading, Notice, PageHeader, SelectField, TextField } from '@club/ui';
import { api, useAction, useApi } from '@club/ui/client';
import { useState } from 'react';
import { MEMBER_STATUS, PERMISSION_LABEL, ROLE_LABEL } from '@/lib/options';
import { Denied, useSession } from '@/lib/session';

function MemberForm({ member, units, onSaved }: { member: Member | null; units: Unit[]; onSaved: (message: string) => void }) {
  const { active, can } = useSession();
  const [role, setRole] = useState<Role>(member?.role ?? 'attendant');
  const [granted, setGranted] = useState<Permission[]>(effectivePermissions(member?.role ?? 'attendant', member?.permissions ?? []));
  const [allUnits, setAllUnits] = useState(member?.allUnits ?? false);
  const [unitIds, setUnitIds] = useState(member?.unitIds ?? []);
  const action = useAction();
  const toggle = <T,>(list: T[], item: T, on: boolean) => (on ? [...list, item] : list.filter((x) => x !== item));
  return (
    <form className="grid gap-4" noValidate onSubmit={(e) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      const defaults = ROLE_PERMISSIONS[role];
      // Envia só o que difere do padrão do perfil.
      const permissions = PERMISSIONS.filter((p) => defaults.includes(p) !== granted.includes(p)).map((permission) => ({ permission, granted: granted.includes(permission) }));
      const scope = { role, allUnits, unitIds: allUnits ? [] : unitIds, permissions };
      void action.run(async () => {
        if (member) await api('PATCH', `/tenant/members/${member.id}`, { ...scope, status: f.get('status') });
        else {
          const { newAccount } = await api<{ newAccount: boolean }>('POST', '/tenant/members', { ...scope, name: f.get('name'), email: f.get('email'), password: f.get('password') });
          return onSaved(newAccount ? 'Pessoa cadastrada. Ela já pode entrar com o e-mail e a senha que você definiu.' : 'Pessoa cadastrada. Ela entra com a conta que já tinha.');
        }
        onSaved('Acesso atualizado.');
      });
    }}>
      {member ? <p className="text-muted">{member.email}</p> : (
        <>
          <TextField label="Nome" name="name" autoComplete="off" required error={action.field('name')} />
          <TextField label="E-mail" name="email" type="email" autoComplete="off" required hint="Use um e-mail que a pessoa acessa: é por ele que ela recupera a senha." error={action.field('email')} />
          <TextField label="Senha inicial" name="password" autoComplete="off" spellCheck={false} required hint="Pelo menos 10 caracteres. Para trocar depois, a pessoa usa Esqueci a senha, na tela de entrada." error={action.field('password')} />
        </>
      )}
      <SelectField label="Perfil" value={role} onChange={(e) => { const r = e.target.value as Role; setRole(r); setGranted([...ROLE_PERMISSIONS[r]]); }}>
        {ROLES.filter((r) => r !== 'owner' || active.role === 'owner').map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
      </SelectField>
      {role !== 'owner' && (
        <fieldset>
          <legend className="font-medium">Permissões</legend>
          <div className="grid sm:grid-cols-2">
            {PERMISSIONS.filter((p) => PERMISSION_LABEL[p]).map((p) => (
              <Checkbox key={p} label={PERMISSION_LABEL[p]!} checked={granted.includes(p)} disabled={!can(p)} onChange={(e) => setGranted(toggle(granted, p, e.target.checked))} />
            ))}
          </div>
        </fieldset>
      )}
      <fieldset>
        <legend className="font-medium">Unidades</legend>
        <Checkbox label="Todas as unidades" checked={allUnits} disabled={!active.allUnits} onChange={(e) => setAllUnits(e.target.checked)} />
        {!allUnits && units.map((u) => <Checkbox key={u.id} label={u.name} checked={unitIds.includes(u.id)} onChange={(e) => setUnitIds(toggle(unitIds, u.id, e.target.checked))} />)}
        {action.field('unitIds') && <p className="text-sm font-medium text-danger">{action.field('unitIds')}</p>}
      </fieldset>
      {member && <SelectField label="Situação" name="status" defaultValue={member.status === 'disabled' ? 'disabled' : 'active'}><option value="active">Ativo</option><option value="disabled">Sem acesso</option></SelectField>}
      <Failure error={action.error} />
      <Button type="submit" busy={action.busy}>{member ? 'Salvar acesso' : 'Cadastrar pessoa'}</Button>
    </form>
  );
}

export default function TeamPage() {
  const { me, active, can } = useSession();
  const members = useApi<Member[]>('/tenant/members');
  const units = useApi<Unit[]>('/tenant/units');
  const [editing, setEditing] = useState<Member | 'new' | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  if (!can('members.manage')) return <Denied />;
  const error = members.error ?? units.error;
  return (
    <>
      <PageHeader title="Equipe" action={<Button onClick={() => { setMessage(null); setEditing('new'); }}>Cadastrar pessoa</Button>}>Cada pessoa acessa só o que o perfil e as unidades permitem.</PageHeader>
      <div className="grid gap-4">
        <Failure error={error} />
        {message && <Notice tone="ok">{message}</Notice>}
        {(!members.data || !units.data) && !error && <Loading />}
        {members.data && units.data && (
          <ul className="divide-y divide-line rounded-xl bg-paper px-5 ring-1 ring-line">
            {members.data.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center justify-between gap-4 py-4">
                <div>
                  <h2>{m.status === 'invited' ? m.email : m.name} {m.status !== 'active' && <Badge tone={MEMBER_STATUS[m.status]?.tone}>{MEMBER_STATUS[m.status]?.label}</Badge>}</h2>
                  <p className="text-muted">{ROLE_LABEL[m.role]}. {m.allUnits ? 'Todas as unidades' : units.data!.filter((u) => m.unitIds.includes(u.id)).map((u) => u.name).join(', ')}</p>
                </div>
                {m.email !== me.email && m.status !== 'invited' && (m.role !== 'owner' || active.role === 'owner') && <Button tone="secondary" onClick={() => { setMessage(null); setEditing(m); }}>Editar acesso</Button>}
              </li>
            ))}
          </ul>
        )}
      </div>
      <Dialog title={editing === 'new' ? 'Cadastrar pessoa' : 'Editar acesso'} open={editing !== null} onClose={() => setEditing(null)}>
        <MemberForm member={editing === 'new' ? null : editing} units={units.data ?? []} onSaved={(text) => { setEditing(null); setMessage(text); members.reload(); }} />
      </Dialog>
    </>
  );
}
