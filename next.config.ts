import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  devIndicators: false,
  // Phones and the TV reach the dev server by LAN IP, not localhost.
  allowedDevOrigins: ['*.local', '192.168.*.*', '10.*.*.*', '172.16.*.*'],
};

export default nextConfig;
