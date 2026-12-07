import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('.', import.meta.url));
export default defineConfig({
  root, plugins: [react()], clearScreen: false,
  // On a mapped network drive realpath turns the I: drive path into the share path; keep the path Vite was given.
  resolve: { preserveSymlinks: true },
  server: { host: '127.0.0.1', port: 1420, strictPort: true },
  build: { target: 'es2022', rollupOptions: { input: { main: `${root}index.html`, pet: `${root}pet.html`, taskbar: `${root}taskbar.html` } } },
});
