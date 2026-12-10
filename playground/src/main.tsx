import { createRoot } from 'react-dom/client';
import './index.css';
import { loadConfig } from './lib/config';
import { App } from './App';

const root = createRoot(document.getElementById('root')!);

loadConfig()
  .then(() => root.render(<App />))
  .catch((err: unknown) => {
    root.render(
      <div className="p-8 text-red-700">
        playground サーバーから設定を取得できませんでした: {err instanceof Error ? err.message : String(err)}
      </div>,
    );
  });
