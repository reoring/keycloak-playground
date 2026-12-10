// 開発用: playground サーバー (3001) と Vite (3000) を同時に起動する。
// Keycloak は docker compose up -d keycloak で起動しておく。
import { spawn } from 'node:child_process';

const backendPort = process.env.BACKEND_PORT ?? '3001';
const children = [
  spawn(process.execPath, ['--watch', 'server/index.ts'], {
    stdio: 'inherit',
    env: {
      ...process.env,
      PORT: backendPort,
      PLAYGROUND_URL: process.env.PLAYGROUND_URL ?? 'http://localhost:3000',
      KEYCLOAK_INTERNAL_URL: process.env.KEYCLOAK_INTERNAL_URL ?? 'http://localhost:8080',
    },
  }),
  spawn('npx', ['vite'], { stdio: 'inherit', env: { ...process.env, BACKEND_PORT: backendPort } }),
];

const stop = () => children.forEach((c) => c.kill('SIGTERM'));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const c of children) c.on('exit', stop);
