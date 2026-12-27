'use client';
import type { MessagingChannel } from '@club/contracts';
import { Failure, Loading, PageHeader } from '@club/ui';
import { useApi } from '@club/ui/client';
import { useState } from 'react';
import { Views } from '@/lib/fields';
import { ChannelNotice } from '@/lib/messaging';
import { Denied, useSession } from '@/lib/session';
import { Campaigns } from './campaigns';
import { Channel } from './channel';
import { Templates } from './templates';

const VIEWS = { campaigns: 'Campanhas', templates: 'Modelos de mensagem', channel: 'WhatsApp e regras' };

export default function CampaignsPage() {
  const { can } = useSession();
  const [view, setView] = useState<keyof typeof VIEWS>('campaigns');
  const channel = useApi<MessagingChannel>(can('campaign.manage') ? '/tenant/messaging' : null);
  if (!can('campaign.manage')) return <Denied />;
  if (channel.error) return <Failure error={channel.error} retry={channel.reload} />;
  if (!channel.data) return <Loading />;
  return (
    <>
      <PageHeader title="Campanhas">Mensagens de WhatsApp para quem aceitou receber promoções.</PageHeader>
      <div className="grid gap-6 *:min-w-0">
        <ChannelNotice channel={channel.data} />
        <Views label="Partes de campanhas" views={VIEWS} value={view} onChange={setView} />
        {view === 'campaigns' && <Campaigns />}
        {view === 'templates' && <Templates />}
        {view === 'channel' && <Channel channel={channel.data} onChange={channel.reload} />}
      </div>
    </>
  );
}
