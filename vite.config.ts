import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: process.env.VITE_BASE_PATH || '/annual_festival_card21/',
  build: { sourcemap: false, target: 'es2022' },
});
