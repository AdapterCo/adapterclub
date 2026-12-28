import { contrast } from '@club/contracts';
import { expect, it } from 'vitest';
import { brandTheme } from '../../packages/ui/src/brand.tsx';

const theme = (color: string) => brandTheme(color) as Record<string, string>;

it('usa a cor da loja nos botões quando o texto branco continua legível', () => {
  expect(theme('#1f4d3a')['--color-pad']).toBe('#1f4d3a');
});

it('mantém contraste AA com qualquer cor de loja, inclusive claras', () => {
  for (const color of ['#1f4d3a', '#f2b705', '#ffffff', '#ff5a5f', '#777777', '#000000', '#00b894']) {
    const t = theme(color);
    expect(contrast(t['--color-pad']!, '#ffffff'), color).toBeGreaterThanOrEqual(4.5);
    expect(contrast(t['--color-pad-deep']!, '#ffffff'), color).toBeGreaterThanOrEqual(4.5);
    expect(contrast('#1d1a36', t['--color-pad-soft']!), color).toBeGreaterThanOrEqual(4.5);
  }
});
