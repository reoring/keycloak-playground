import { useState, type ReactNode } from 'react';
import { t, tr } from '../lib/i18n';
import { audOf, decodeJwt, expiryText, TYP_LABEL } from '../lib/jwt';
import { tokenLabel, useWallet, type TokenKind, type WalletToken } from '../lib/wallet';
import { openJwt } from './JwtModal';
import { Badge, Button, Field, inputClass, useNow } from './ui';

/** ウォレットのトークンから選ぶ (または貼り付ける) */
export function TokenPicker({
  value,
  onChange,
  kinds,
  label,
  hint,
  filter,
}: {
  value: string;
  onChange: (raw: string, token?: WalletToken) => void;
  kinds?: TokenKind[];
  label: ReactNode;
  hint?: ReactNode;
  filter?: (t: WalletToken) => boolean;
}) {
  const tokens = useWallet();
  const now = useNow(5000);
  const [manual, setManual] = useState(false);
  const list = tokens.filter((tok) => (!kinds || kinds.includes(tok.kind)) && (!filter || filter(tok))).slice().reverse();
  const selected = list.find((tok) => tok.raw === value);
  return (
    <Field label={label} hint={hint}>
      <div className="flex gap-2">
        <select
          className={`${inputClass} font-sans`}
          value={selected?.id ?? ''}
          onChange={(e) => {
            const tok = list.find((x) => x.id === e.target.value);
            onChange(tok?.raw ?? '', tok);
          }}
        >
          <option value="">
            {list.length
              ? t(`— ウォレットから選ぶ (${list.length} 件) —`, `— pick from the wallet (${list.length}) —`)
              : t('— ウォレットが空です。先にトークンを取得してください —', '— the wallet is empty; get a token first —')}
          </option>
          {list.map((tok) => (
            <option key={tok.id} value={tok.id}>
              {tokenLabel(tok)} · {expiryText(decodeJwt(tok.raw)?.payload.exp, now)}
            </option>
          ))}
        </select>
        <Button variant="secondary" small onClick={() => setManual(!manual)}>
          {manual ? t('閉じる', 'Close') : t('貼り付け', 'Paste')}
        </Button>
      </div>
      {manual && (
        <textarea className={`${inputClass} mt-1 break-all`} rows={3} placeholder="eyJ..." value={value} onChange={(e) => onChange(e.target.value.trim())} />
      )}
      {value && <TokenSummary raw={value} />}
    </Field>
  );
}

/** トークンの要点を 1 行で */
export function TokenSummary({ raw }: { raw: string }) {
  const now = useNow();
  const d = decodeJwt(raw);
  if (!d) return <div className="text-xs text-slate-500">{t('JWT ではない文字列です', 'This is not a JWT')}</div>;
  const p = d.payload;
  const expired = typeof p.exp === 'number' && p.exp * 1000 < now;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
      <Badge color="indigo">{TYP_LABEL[String(p.typ)] ? tr(TYP_LABEL[String(p.typ)]) : String(p.typ)}</Badge>
      {p.preferred_username !== undefined && <Badge color="sky">{String(p.preferred_username)}</Badge>}
      {p.azp !== undefined && <Badge>azp: {String(p.azp)}</Badge>}
      <Badge color="amber">aud: {audOf(p).join(', ') || t('(なし)', '(none)')}</Badge>
      {p.scope !== undefined && <Badge>scope: {String(p.scope) || t('(空)', '(empty)')}</Badge>}
      {p.may_act !== undefined && <Badge color="violet">may_act</Badge>}
      {p.act !== undefined && <Badge color="violet">act</Badge>}
      <Badge color={expired ? 'red' : 'green'}>{expiryText(p.exp, now)}</Badge>
      <button type="button" className="text-indigo-600 underline hover:text-indigo-800" onClick={() => openJwt(raw)}>
        {t('中身を見る', 'Inspect')}
      </button>
    </div>
  );
}
