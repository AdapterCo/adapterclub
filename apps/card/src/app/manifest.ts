import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Adapter Club', short_name: 'Club', description: 'Seus cartões fidelidade.', lang: 'pt-BR', start_url: '/cartoes', display: 'standalone',
    background_color: '#eceef6', theme_color: '#3b2a8c', icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' }],
  };
}
