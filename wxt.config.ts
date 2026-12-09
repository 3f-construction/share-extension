import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  vite: () => ({
    plugins: [tailwindcss()],
  }),
  manifest: {
    name: '3F Secure Share for Gmail',
    version: '1.0.0',
    description:
      'Attach and request encrypted files up to 1 GB directly in Gmail via 3F Secure Share.',
    permissions: ['identity', 'storage', 'offscreen'],
    host_permissions: ['https://share.3fconstruction.net/*'],
    action: {
      default_title: '3F Secure Share',
      default_icon: {
        16: 'icons/icon-16.png',
        32: 'icons/icon-32.png',
        48: 'icons/icon-48.png',
        128: 'icons/icon-128.png',
      },
    },
    icons: {
      16: 'icons/icon-16.png',
      32: 'icons/icon-32.png',
      48: 'icons/icon-48.png',
      128: 'icons/icon-128.png',
    },
  },
});
