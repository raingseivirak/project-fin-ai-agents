import type { NextConfig } from 'next';

const config: NextConfig = {
  transpilePackages: ['@finai/shared-types'],
  experimental: {
    serverActions: { allowedOrigins: ['localhost:3000'] },
  },
  typescript: {
    ignoreBuildErrors: true,
  },
};

export default config;
