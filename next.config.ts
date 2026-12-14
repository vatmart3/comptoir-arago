import type { NextConfig } from 'next';

// COMPTOIR fonctionne comme une appli client (données Supabase côté navigateur, hors ligne) :
// pas de Cache Components / pré-rendu partiel.
const nextConfig: NextConfig = {
  devIndicators: false,
  turbopack: {
    rules: {
      '*.css': {
        loaders: ['@tailwindcss/turbopack'],
        as: '*.css',
      },
    },
  },
  async headers() {
    return [
      { source: '/sw.js', headers: [{ key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' }, { key: 'Service-Worker-Allowed', value: '/' }] },
    ];
  },
};

export default nextConfig;
