import { useState } from 'react';
import { getLang, t, tr, type Text } from '../lib/i18n';
import { looksLikeJwt } from '../lib/jwt';
import { LANES } from '../lib/realm';
import { clearTrace, useTrace, type TraceEntry } from '../lib/trace';
import { JsonView } from './JsonView';
import { openJwt } from './JwtModal';
import { Badge, Button, inputClass, StatusBadge } from './ui';

export function Lane({ name }: { name: string }) {
  const lane = LANES[name];
  return <span className={`rounded border px-1 py-px text-[10px] font-medium whitespace-nowrap ${lane?.className ?? 'border-slate-300 bg-white'}`}>{lane ? tr(lane.label) : name}</span>;
}

const time = (ts: number) =>
  new Date(ts).toLocaleTimeString(getLang() === 'ja' ? 'ja-JP' : 'en-US', { hour12: false }) + '.' + String(Math.floor(ts) % 1000).padStart(3, '0');

const KIND_LABEL: Record<TraceEntry['kind'], Text> = {
  http: { ja: '', en: '' },
  redirect: { ja: 'リダイレクト', en: 'redirect' },
  incoming: { ja: '受信', en: 'incoming' },
  note: { ja: 'メモ', en: 'note' },
};

export function TracePanel({ onClose }: { onClose: () => void }) {
  const entries = useTrace();
  const [filter, setFilter] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const q = filter.toLowerCase();
  const list = entries
    .filter((e) => !q || `${e.label} ${e.from} ${e.to} ${e.request?.url ?? ''}`.toLowerCase().includes(q))
    .slice()
    .reverse();
  return (
    <aside className="flex h-full w-[460px] shrink-0 flex-col border-l border-slate-200 bg-white">
      <div className="flex items-center gap-2 border-b border-slate-200 px-3 py-2">
        <h2 className="text-sm font-semibold whitespace-nowrap text-slate-900">{t('HTTP トレース', 'HTTP trace')}</h2>
        <Badge>{entries.length}</Badge>
        <input className={`${inputClass} font-sans`} placeholder={t('絞り込み', 'Filter')} value={filter} onChange={(e) => setFilter(e.target.value)} />
        <Button variant="ghost" small onClick={() => void clearTrace()}>
          {t('クリア', 'Clear')}
        </Button>
        <Button variant="ghost" small onClick={onClose} title={t('閉じる', 'Close')}>
          ✕
        </Button>
      </div>
      <div className="flex-1 overflow-y-auto">
        {list.length === 0 && (
          <p className="p-4 text-xs leading-relaxed text-slate-500">
            {t(
              'まだ通信はありません。左のメニューからフローを試すと、playground・API・Keycloak の間の HTTP のやりとりがここに流れます。',
              'No traffic yet. Try a flow from the menu on the left and the HTTP exchanges between the playground, the APIs and Keycloak will show up here.',
            )}
          </p>
        )}
        {list.map((e) => (
          <div key={e.id} className="flash border-b border-slate-100">
            <button type="button" className="w-full px-3 py-2 text-left hover:bg-slate-50" onClick={() => setOpenId(openId === e.id ? null : e.id)}>
              <div className="flex items-center gap-1.5 text-[11px]">
                <span className="font-mono text-slate-400">{time(e.ts)}</span>
                <Lane name={e.from} />
                <span className="text-slate-400">→</span>
                <Lane name={e.to} />
                {tr(KIND_LABEL[e.kind]) && <Badge color="violet">{tr(KIND_LABEL[e.kind])}</Badge>}
                <span className="ml-auto flex items-center gap-1">
                  {e.kind === 'http' && <StatusBadge status={e.response?.status} error={e.error} />}
                  {e.durationMs !== undefined && <span className="text-slate-400">{Math.round(e.durationMs)}ms</span>}
                </span>
              </div>
              <div className="mt-0.5 text-xs font-medium text-slate-800">{e.label}</div>
              {e.request && (
                <div className="truncate font-mono text-[10px] text-slate-500">
                  {e.request.method} {e.request.url.replace(/^https?:\/\/[^/]+/, '')}
                </div>
              )}
            </button>
            {openId === e.id && (
              <div className="bg-slate-50 px-3 pt-1 pb-3">
                <TraceDetail entry={e} />
              </div>
            )}
          </div>
        ))}
      </div>
    </aside>
  );
}

function headerHint(key: string, value: string): string | null {
  if (key.toLowerCase() !== 'authorization') return null;
  const basic = value.match(/^Basic\s+(.+)$/i);
  if (basic) {
    try {
      return `= Base64("${atob(basic[1])}")`;
    } catch {
      return null;
    }
  }
  return null;
}

function BodyView({ body, contentType }: { body: string; contentType: string }) {
  if (!body) return <div className="text-[11px] text-slate-500">{t('(ボディなし)', '(no body)')}</div>;
  if (contentType.includes('x-www-form-urlencoded')) {
    const params = [...new URLSearchParams(body)];
    return (
      <table className="w-full font-mono text-[11px]">
        <tbody>
          {params.map(([k, v], i) => (
            <tr key={i} className="border-b border-slate-200 align-top">
              <td className="py-0.5 pr-2 font-semibold whitespace-nowrap">{k}</td>
              <td className="py-0.5 break-all">
                {looksLikeJwt(v) ? (
                  <button type="button" className="text-emerald-700 underline decoration-dotted" onClick={() => openJwt(v)}>
                    {v.slice(0, 28)}… ({t('JWT をデコード', 'decode JWT')})
                  </button>
                ) : (
                  v
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  try {
    return <JsonView value={JSON.parse(body)} />;
  } catch {
    return <pre className="overflow-x-auto font-mono text-[11px] break-all whitespace-pre-wrap">{body}</pre>;
  }
}

function HeaderTable({ headers }: { headers: Record<string, string> }) {
  const entries = Object.entries(headers);
  if (!entries.length) return null;
  return (
    <table className="w-full font-mono text-[11px]">
      <tbody>
        {entries.map(([k, v]) => {
          const bearer = v.match(/^Bearer\s+(.+)$/i)?.[1];
          return (
            <tr key={k} className="border-b border-slate-200 align-top">
              <td className="py-0.5 pr-2 font-semibold whitespace-nowrap">{k}</td>
              <td className="py-0.5 break-all">
                {bearer && looksLikeJwt(bearer) ? (
                  <button type="button" className="text-emerald-700 underline decoration-dotted" onClick={() => openJwt(bearer)}>
                    Bearer {bearer.slice(0, 24)}… ({t('JWT をデコード', 'decode JWT')})
                  </button>
                ) : (
                  v
                )}
                {headerHint(k, v) && <div className="text-slate-500">{headerHint(k, v)}</div>}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function TraceDetail({ entry }: { entry: TraceEntry }) {
  const req = entry.request;
  const res = entry.response;
  const reqType = Object.entries(req?.headers ?? {}).find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? '';
  return (
    <div className="space-y-3 text-xs">
      {req && (
        <div className="space-y-1">
          <div className="font-semibold text-slate-600">{t('リクエスト', 'Request')}</div>
          <div className="font-mono text-[11px] break-all">
            <span className="font-bold">{req.method}</span> {req.url}
          </div>
          {req.actualUrl && <div className="text-[11px] text-slate-500">{t(`コンテナ内部では ${req.actualUrl} に送信`, `Sent to ${req.actualUrl} inside the container network`)}</div>}
          <HeaderTable headers={req.headers} />
          {req.body !== undefined && <BodyView body={req.body} contentType={reqType} />}
        </div>
      )}
      {entry.error && (
        <div className="rounded bg-rose-50 px-2 py-1 text-rose-800">
          {t('通信エラー', 'Network error')}: {entry.error}
        </div>
      )}
      {res && (
        <div className="space-y-1">
          <div className="flex items-center gap-2 font-semibold text-slate-600">
            {t('レスポンス', 'Response')} <StatusBadge status={res.status} /> <span className="font-normal text-slate-500">{res.statusText}</span>
          </div>
          <details>
            <summary className="cursor-pointer text-[11px] text-slate-500">{t('ヘッダー', 'Headers')}</summary>
            <HeaderTable headers={res.headers} />
          </details>
          <BodyView body={res.body} contentType={res.headers['content-type'] ?? ''} />
        </div>
      )}
    </div>
  );
}
