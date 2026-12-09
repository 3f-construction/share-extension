import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

// Pinned RSA public key for unpacked multi-machine installs (deterministic Extension ID: noanicankdlcfljlblfalbbdhggoiiaa).
// Automatically omitted when packaging for Chrome Web Store (`npm run zip` sets CWS_PACKAGE=1).
const PINNED_EXTENSION_PUBLIC_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAoqDgwZV11HDIKdt4ujXmzpRY43B5vjen3damn521Mj5eeU7F63U0ZCUDNXESo5QC7RpdUvbkBZ6zki+lWEPv92xzkaDEEXW5Y5vDJAf1VqxvPH6C7z61IpjoOFjcUNPppi8Dg+IPsENk7jrzEpatjzq0RUt8StImG00saKK2lHznQgsqvfoETFm0/Iyj/rA8WubpI/NGJo8i0SFH8Zyu/mTt8d8CmIvwZRdAJCujI79c0AqiE8SfmztwMoZSp1g+evqDGP7Hp28kVZ8ee3aWeTXxeOT90Gci8i+X0kUkeQT8EBm1SS0VHWneXqQWPOrhEbABm+kpco99TYG67Lw/tQIDAQAB';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  vite: () => ({
    plugins: [tailwindcss()],
  }),
  manifest: {
    ...(process.env.CWS_PACKAGE === '1' ? {} : { key: PINNED_EXTENSION_PUBLIC_KEY }),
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
