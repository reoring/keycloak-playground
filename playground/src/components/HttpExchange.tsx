import { useState, type ReactNode } from 'react';
import { t } from '../lib/i18n';
import { buildRequest, responseJson, send, type BuiltRequest, type RequestSpec, type Row } from '../lib/http';
import type { TraceEntry } from '../lib/trace';
import { JsonView } from './JsonView';
import { RowsEditor } from './RowsEditor';
import { Button, Callout, inputBase, StatusBadge } from './ui';

export function rawHttp(b: BuiltRequest): string {
  const u = new URL(b.url);
  const lines = [`${b.method} ${u.pathname}${u.search} HTTP/1.1`, `Host: ${u.host}`, ...Object.entries(b.headers).map(([k, v]) => `${k}: ${v}`)];
  return lines.join('\n') + (b.body !== undefined ? `\n\n${b.body}` : '');
}

/**
 * 送る前に中身を見て・編集できる HTTP リクエスト。
 * 親が spec を変えると編集内容はリセットされる。
 */
export function HttpExchange({
  spec,
  runId,
  prepare,
  onResponse,
  sendLabel,
  disabled,
  children,
}: {
  spec: RequestSpec;
  runId?: string;
  /** Refresh short-lived request material after editing, immediately before sending. */
  prepare?: (request: RequestSpec) => Promise<RequestSpec>;
  onResponse?: (entry: TraceEntry, json: Record<string, unknown> | undefined) => void;
  sendLabel?: string;
  disabled?: boolean;
  /** 送信ボタンの横に置く補足 */
  children?: ReactNode;
}) {
  const specKey = JSON.stringify(spec);
  const [base, setBase] = useState(specKey);
  const [url, setUrl] = useState(spec.url);
  const [params, setParams] = useState<Row[]>(spec.params ?? []);
  const [headers, setHeaders] = useState<Row[]>(spec.headers ?? []);
  const [entry, setEntry] = useState<TraceEntry | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (specKey !== base) {
    setBase(specKey);
    setUrl(spec.url);
    setParams(spec.params ?? []);
    setHeaders(spec.headers ?? []);
    setEntry(null);
    setError(null);
  }

  const current: RequestSpec = { ...spec, url, params, headers };
  let built: BuiltRequest | null = null;
  try {
    built = buildRequest(current);
  } catch {
    built = null;
  }

  async function onSend() {
    setSending(true);
    setError(null);
    try {
      const e = await send(prepare ? await prepare(current) : current, runId);
      setEntry(e);
      onResponse?.(e, responseJson(e));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <span className={`rounded px-2 py-1 font-mono text-xs font-bold ${spec.method === 'GET' ? 'bg-sky-100 text-sky-800' : 'bg-amber-100 text-amber-800'}`}>{spec.method}</span>
        <input className={`${inputBase} min-w-0 flex-1`} value={url} onChange={(e) => setUrl(e.target.value)} />
        <Button onClick={() => void onSend()} disabled={sending || disabled}>
          {sending ? t('送信中…', 'Sending…') : (sendLabel ?? t('送信', 'Send'))} ▶
        </Button>
      </div>
      {children}
      {(params.length > 0 || spec.method === 'POST') && (
        <div>
          <div className="mb-1 text-xs font-semibold text-slate-600">{spec.method === 'GET' ? t('クエリパラメータ', 'Query parameters') : t('ボディ (application/x-www-form-urlencoded)', 'Body (application/x-www-form-urlencoded)')}</div>
          <RowsEditor rows={params} onChange={setParams} addLabel={t('+ パラメータを追加', '+ Add parameter')} />
        </div>
      )}
      <details className="text-xs">
        <summary className="cursor-pointer font-semibold text-slate-600">
          {t('ヘッダー', 'Headers')} ({headers.filter((h) => h.enabled !== false).length})
        </summary>
        <div className="mt-2">
          <RowsEditor rows={headers} onChange={setHeaders} addLabel={t('+ ヘッダーを追加', '+ Add header')} />
        </div>
      </details>
      {built && (
        <details className="text-xs">
          <summary className="cursor-pointer font-semibold text-slate-600">{t('実際に送る HTTP リクエスト', 'The HTTP request that will be sent')}</summary>
          <pre className="mt-2 overflow-x-auto rounded-md bg-slate-100 p-3 font-mono text-[11px] break-all whitespace-pre-wrap text-slate-700">{rawHttp(built)}</pre>
        </details>
      )}
      {error && <Callout kind="danger">{error}</Callout>}
      {entry && <ResponseView entry={entry} />}
    </div>
  );
}

export function ResponseView({ entry }: { entry: TraceEntry }) {
  const json = responseJson(entry);
  const res = entry.response;
  const err = json && typeof json.error === 'string' ? json : undefined;
  return (
    <div className="space-y-2 rounded-md border border-slate-200 bg-slate-50 p-3">
      <div className="flex items-center gap-2 text-xs">
        <span className="font-semibold text-slate-600">{t('レスポンス', 'Response')}</span>
        <StatusBadge status={res?.status} error={entry.error} />
        <span className="text-slate-500">{res?.statusText}</span>
        {entry.durationMs !== undefined && <span className="text-slate-400">{Math.round(entry.durationMs)} ms</span>}
      </div>
      {entry.error && <Callout kind="danger">{entry.error}</Callout>}
      {err && (
        <Callout kind="warn" title={`${t('エラー', 'Error')}: ${String(err.error)}`}>
          {String(err.error_description ?? err.message ?? '')}
        </Callout>
      )}
      {res &&
        (json !== undefined ? (
          <JsonView value={json} />
        ) : res.body ? (
          <pre className="overflow-x-auto rounded bg-white p-2 font-mono text-xs whitespace-pre-wrap">{res.body}</pre>
        ) : (
          <div className="text-xs text-slate-500">{t('(ボディなし)', '(no body)')}</div>
        ))}
      {res && (
        <details className="text-xs">
          <summary className="cursor-pointer text-slate-600">{t('レスポンスヘッダー', 'Response headers')}</summary>
          <table className="mt-1 w-full font-mono text-[11px]">
            <tbody>
              {Object.entries(res.headers).map(([k, v]) => (
                <tr key={k} className="border-b border-slate-200 align-top">
                  <td className="py-0.5 pr-2 font-semibold whitespace-nowrap">{k}</td>
                  <td className="py-0.5 break-all">{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </div>
  );
}
