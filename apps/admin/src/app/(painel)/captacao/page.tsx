'use client';
import type { CaptureLink } from '@club/contracts';
import { Button, buttonClass, Failure, Loading, Notice, PageHeader, Panel, QrImage } from '@club/ui';
import { useApi } from '@club/ui/client';
import { useState } from 'react';

export default function CapturePage() {
  const { data, error, reload } = useApi<CaptureLink>('/tenant/capture-link');
  const [copied, setCopied] = useState<boolean | null>(null);
  if (error) return <Failure error={error} retry={reload} />;
  if (!data) return <Loading />;
  return (
    <>
      <PageHeader title="QR Code e NFC">Este link é permanente e abre a página de entrada do seu clube. QR Code e NFC são duas formas de abrir a mesma página.</PageHeader>
      <div className="grid items-start gap-x-12 gap-y-8 lg:grid-cols-2">
        <Panel title="QR Code">
          <div className="grid gap-4">
            {data.publicationStatus !== 'published' && <Notice tone="warn">A página ainda não está publicada. Quem abrir o link agora verá um aviso de indisponível.</Notice>}
            <QrImage svg={data.svg} label={`QR Code de ${data.url}`} />
            <div className="flex flex-wrap justify-center gap-3">
              <a href={data.png} download="adapter-club-qrcode.png" className={buttonClass()}>Baixar PNG</a>
              <a href={`data:image/svg+xml;utf8,${encodeURIComponent(data.svg)}`} download="adapter-club-qrcode.svg" className={buttonClass('secondary')}>Baixar SVG</a>
            </div>
          </div>
        </Panel>
        <div className="grid gap-6">
          <Panel title="Link">
            <p data-testid="capture-url" className="mb-4 rounded-lg bg-wash p-3 font-medium break-all">{data.url}</p>
            <div className="flex flex-wrap items-center gap-3">
              <Button onClick={() => void navigator.clipboard.writeText(data.url).then(() => setCopied(true), () => setCopied(false))}>Copiar link</Button>
              <a href={data.url} target="_blank" rel="noreferrer" className={buttonClass('secondary')}>Abrir página</a>
              <span role="status">{copied === true ? 'Link copiado.' : copied === false ? 'Não foi possível copiar. Selecione o texto acima.' : ''}</span>
            </div>
          </Panel>
          <Panel title="Usar em uma tag NFC">
            <ol className="grid list-decimal gap-2 pl-5">
              <li>Copie o link acima.</li>
              <li>Em um aplicativo de gravação NFC, grave o link na tag como endereço web (URL).</li>
              <li>Aproxime celulares compatíveis, Android e iPhone, e confira se a página abre.</li>
            </ol>
            <p className="mt-3 text-muted">Não é preciso bloquear a tag. Se o celular não tiver NFC, o QR Code leva à mesma página.</p>
          </Panel>
          <Notice>Abrir a página não dá carimbo. A visita só vale quando a equipe confirma no Atendimento.</Notice>
        </div>
      </div>
    </>
  );
}
