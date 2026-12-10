import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// npm run dev: Vite (3000) が画面を配信し、API は playground サーバー (3001) へプロキシする。
// redirect_uri が http://localhost:3000/callback 固定なので、開発時も 3000 番で開く。
const backend = `http://localhost:${process.env.BACKEND_PORT ?? 3001}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // ローカルで使う学習用ツールなので 1 バンドルのままにする
  build: { chunkSizeWarningLimit: 1024 },
  server: {
    port: 3000,
    strictPort: true,
    proxy: {
      '/api': backend,
      '/mock': backend,
      '/backchannel-logout': backend,
    },
  },
});
