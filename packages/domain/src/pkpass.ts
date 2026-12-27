/**
 * Arquivo .pkpass: ZIP com pass.json, imagens, manifesto e assinatura PKCS#7 separada (RFC 5652).
 * Formatos pequenos e estáveis, escritos aqui sobre node:crypto. Os testes conferem a assinatura com o OpenSSL.
 */
import { createHash, generateKeyPairSync, type KeyObject, randomBytes, sign, X509Certificate } from 'node:crypto';
import { crc32 } from 'node:zlib';

export type Signer = { cert: X509Certificate; key: KeyObject; chain: X509Certificate[] };

// ---------- DER ----------
const der = (tag: number, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  const size: number[] = [];
  for (let n = body.length; n; n = Math.floor(n / 256)) size.unshift(n % 256);
  return Buffer.concat([Buffer.from(body.length < 128 ? [tag, body.length] : [tag, 0x80 | size.length, ...size]), body]);
};
const seq = (...parts: Buffer[]) => der(0x30, ...parts);
/** DER exige os elementos do conjunto em ordem de bytes. */
const setOf = (tag: number, parts: Buffer[]) => der(tag, ...[...parts].sort((a, b) => Buffer.compare(a, b)));
const int = (n: number) => der(0x02, Buffer.from([n]));
const oid = (hex: string) => der(0x06, Buffer.from(hex, 'hex'));
const NULL = Buffer.from([0x05, 0x00]);
const utcTime = (d: Date) => der(0x17, Buffer.from(`${d.toISOString().replace(/[-:T]/g, '').slice(2, 14)}Z`));
const OID = {
  data: '2a864886f70d010701', signedData: '2a864886f70d010702', contentType: '2a864886f70d010903', messageDigest: '2a864886f70d010904', signingTime: '2a864886f70d010905',
  sha256: '608648016503040201', rsa: '2a864886f70d010101', rsaSha256: '2a864886f70d01010b', uid: '0992268993f22c640101', commonName: '550403', unit: '55040b',
};

/** Posição do conteúdo e do fim de um elemento DER. */
function element(b: Buffer, at: number) {
  const first = b[at + 1]!;
  const extra = first < 128 ? 0 : first & 0x7f;
  const start = at + 2 + extra;
  return { start, end: start + (extra ? b.readUIntBE(at + 2, extra) : first) };
}
/** Emissor e número de série, como estão no certificado. */
function issuerAndSerial(cert: X509Certificate) {
  const b = cert.raw;
  let at = element(b, element(b, 0).start).start;
  if (b[at] === 0xa0) at = element(b, at).end;
  const serial = b.subarray(at, element(b, at).end);
  at = element(b, element(b, at).end).end;
  return seq(b.subarray(at, element(b, at).end), serial);
}

export function signDetached(content: Buffer, { cert, key, chain }: Signer, at = new Date()): Buffer {
  const attribute = (id: string, value: Buffer) => seq(oid(id), der(0x31, value));
  const attributes = [
    attribute(OID.contentType, oid(OID.data)), attribute(OID.signingTime, utcTime(at)),
    attribute(OID.messageDigest, der(0x04, createHash('sha256').update(content).digest())),
  ];
  const digest = seq(oid(OID.sha256), NULL);
  return seq(oid(OID.signedData), der(0xa0, seq(
    int(1), der(0x31, digest), seq(oid(OID.data)), der(0xa0, cert.raw, ...chain.map((c) => c.raw)),
    // A assinatura cobre os atributos com a etiqueta SET; no arquivo eles levam a etiqueta [0].
    der(0x31, seq(int(1), issuerAndSerial(cert), digest, setOf(0xa0, attributes), seq(oid(OID.rsa), NULL), der(0x04, sign('sha256', setOf(0x31, attributes), key)))),
  )));
}

/** Certificado de teste: produz um .pkpass íntegro que nenhum iPhone aceita, porque não vem da Apple. */
export function testSigner(passTypeId: string, teamId: string): Signer {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const name = seq(...[[OID.uid, passTypeId], [OID.commonName, 'Adapter Club: teste'], [OID.unit, teamId]].map(([id, v]) => der(0x31, seq(oid(id!), der(0x0c, Buffer.from(v!))))));
  const algorithm = seq(oid(OID.rsaSha256), NULL);
  const serial = randomBytes(8);
  serial[0] = 0x4d;
  const year = 365 * 86_400_000;
  const body = seq(der(0x02, serial), algorithm, name, seq(utcTime(new Date(Date.now() - 86_400_000)), utcTime(new Date(Date.now() + year))), name, publicKey.export({ type: 'spki', format: 'der' }));
  const cert = new X509Certificate(seq(body, algorithm, der(0x03, Buffer.from([0]), sign('sha256', body, privateKey))));
  return { cert, key: privateKey, chain: [] };
}

// ---------- ZIP ----------
/** Sem compressão: PNG já é comprimido e o JSON é pequeno. */
export function zip(files: Record<string, Buffer>): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [path, data] of Object.entries(files)) {
    const name = Buffer.from(path);
    // Versão 2.0, sem compressão, data fixa de 1º/1/1980.
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(0x21, 8);
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(data.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(name.length, 22);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    const entry = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), common, name, data]);
    local.push(entry);
    central.push(Buffer.concat([Buffer.from('PK\x01\x02\x14\x00', 'latin1'), common, tail, name]));
    offset += entry.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1');
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

export function buildPkpass(pass: object, images: Record<string, Buffer>, signer: Signer): Buffer {
  const files: Record<string, Buffer> = { 'pass.json': Buffer.from(JSON.stringify(pass)), ...images };
  // SHA-1 é o que o formato da Apple define para o manifesto; a assinatura usa SHA-256.
  const manifest = Buffer.from(JSON.stringify(Object.fromEntries(Object.entries(files).map(([name, data]) => [name, createHash('sha1').update(data).digest('hex')]))));
  return zip({ ...files, 'manifest.json': manifest, signature: signDetached(manifest, signer) });
}
