/** Contratos de serviços externos e suas implementações locais. */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Controller, Get, Inject, Injectable, Param, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import sharp from 'sharp';
import { Public } from './access.ts';
import { ApiException, Doc, ENV, type Env, invalid, notFound } from './core.ts';

// ---------- Mensagens transacionais (OTP, recuperação de senha e confirmação de e-mail). Nunca marketing. ----------
export type OutgoingMessage =
  | { channel: 'phone'; to: string; purpose: 'otp'; code: string }
  | { channel: 'email'; to: string; purpose: 'password_reset' | 'email_confirm'; link: string };

export abstract class Messenger {
  abstract send(message: OutgoingMessage): Promise<void>;
}

/** Simulador: guarda em memória e só existe em development/test (packages/config bloqueia produção). */
@Injectable()
export class DevMessenger extends Messenger {
  private readonly sent: OutgoingMessage[] = [];
  async send(message: OutgoingMessage) {
    this.sent.unshift(message);
    this.sent.length = Math.min(this.sent.length, 200);
  }
  last(to: string) {
    return this.sent.find((m) => m.to === to);
  }
}

/** Registrado apenas em development/test: mostra a mensagem que um provedor real entregaria. */
@Controller('dev')
export class DevController {
  constructor(@Inject(Messenger) private readonly messenger: DevMessenger) {}
  @Public() @Doc('Simulador: última mensagem enviada a um contato (somente dev/test)')
  @Get('messages')
  last(@Query('to') to: string) {
    return this.messenger.last(to) ?? null;
  }
}

// ---------- Arquivos ----------
export abstract class Storage {
  abstract put(key: string, data: Buffer): Promise<void>;
  abstract get(key: string): Promise<Buffer | null>;
}

@Injectable()
export class LocalStorage extends Storage {
  private readonly dir: string;
  constructor(@Inject(ENV) env: Env) {
    super();
    this.dir = path.resolve(env.STORAGE_DIR);
  }
  async put(key: string, data: Buffer) {
    await mkdir(this.dir, { recursive: true });
    await writeFile(path.join(this.dir, path.basename(key)), data, { flag: 'wx' });
  }
  async get(key: string) {
    try {
      return await readFile(path.join(this.dir, path.basename(key)));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  }
}

/** Decodifica e regrava a imagem: o arquivo servido nunca é o que foi enviado. */
export async function processImage(input: Buffer, field: string): Promise<{ key: string; data: Buffer }> {
  const reject = invalid(field, 'Envie uma imagem PNG, JPEG ou WebP de até 4000 x 4000 pixels.');
  try {
    const image = sharp(input, { limitInputPixels: 4000 * 4000, failOn: 'error' });
    const meta = await image.metadata();
    if (!['png', 'jpeg', 'webp'].includes(meta.format)) throw reject;
    if (meta.width < 64 || meta.height < 64) throw invalid(field, 'A imagem precisa ter ao menos 64 x 64 pixels.');
    const data = await image.rotate().resize(512, 512, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 88 }).toBuffer();
    return { key: `${randomUUID()}.webp`, data };
  } catch (e) {
    throw e instanceof ApiException ? e : reject;
  }
}

@Controller('files')
export class FilesController {
  constructor(@Inject(Storage) private readonly storage: Storage) {}
  @Public() @Doc('Logo ou imagem de recompensa (nome aleatório)')
  @Get(':key')
  async file(@Param('key') key: string, @Res() res: Response) {
    const data = /^[0-9a-f-]{36}\.webp$/.test(key) ? await this.storage.get(key) : null;
    if (!data) throw notFound('Arquivo');
    res.set({
      'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=31536000, immutable',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    }).send(data);
  }
}
