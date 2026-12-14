import type { MetadataRoute } from 'next';

// Appli installable (écran d'accueil du téléphone ou de la tablette du club).
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: 'COMPTOIR — caisse et stock de la buvette',
    short_name: 'COMPTOIR',
    description: 'Encaisser en 3 gestes, suivre le stock en temps réel, même sans réseau.',
    lang: 'fr',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: '#0C1B33',
    theme_color: '#0C1B33',
    categories: ['business', 'productivity'],
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
    shortcuts: [
      { name: 'Caisse', url: '/caisse', icons: [{ src: '/icons/icon-192.png', sizes: '192x192' }] },
      { name: 'Gestion', url: '/gestion', icons: [{ src: '/icons/icon-192.png', sizes: '192x192' }] },
    ],
  };
}
