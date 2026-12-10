import { useState } from 'react';
import { t, tr, type Text } from '../lib/i18n';
import { CLAIM_INFO } from '../lib/jwt';
import { ClaimValue } from './JwtView';
import { useNow } from './ui';

type Status = 'same' | 'changed' | 'added' | 'removed';

const ROW_STYLE: Record<Status, string> = {
  same: '',
  changed: 'bg-amber-50',
  added: 'bg-emerald-50',
  removed: 'bg-rose-50',
};

const STATUS_LABEL: Record<Status, Text> = {
  same: { ja: '', en: '' },
  changed: { ja: '変化', en: 'changed' },
  added: { ja: '追加', en: 'added' },
  removed: { ja: '消えた', en: 'removed' },
};

/** 2 つのトークンのクレームを並べて差分を見る */
export function ClaimDiff({
  before,
  after,
  beforeLabel,
  afterLabel,
  focus = ['typ', 'azp', 'aud', 'sub', 'scope', 'resource_access', 'realm_access', 'sid', 'exp', 'act', 'may_act'],
}: {
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  beforeLabel: string;
  afterLabel: string;
  focus?: string[];
}) {
  const now = useNow();
  const [showAll, setShowAll] = useState(false);
  const keys = [...new Set([...focus, ...Object.keys(before), ...Object.keys(after)])].filter((k) => k in before || k in after);
  const rows = keys.map((k) => {
    const status: Status = !(k in before) ? 'added' : !(k in after) ? 'removed' : JSON.stringify(before[k]) === JSON.stringify(after[k]) ? 'same' : 'changed';
    return { k, status };
  });
  const visible = rows.filter((r) => showAll || r.status !== 'same' || focus.includes(r.k));
  return (
    <div className="space-y-1">
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-slate-200 text-left text-slate-500">
            <th className="w-32 py-1">{t('クレーム', 'Claim')}</th>
            <th className="py-1">{beforeLabel}</th>
            <th className="py-1">{afterLabel}</th>
            <th className="w-14 py-1" />
          </tr>
        </thead>
        <tbody>
          {visible.map(({ k, status }) => (
            <tr key={k} className={`border-b border-slate-100 align-top ${ROW_STYLE[status]}`} title={CLAIM_INFO[k] && tr(CLAIM_INFO[k])}>
              <td className="py-1 pr-2 font-mono font-semibold">{k}</td>
              <td className="py-1 pr-2">{k in before ? <ClaimValue name={k} value={before[k]} now={now} /> : <span className="text-slate-400">—</span>}</td>
              <td className="py-1 pr-2">{k in after ? <ClaimValue name={k} value={after[k]} now={now} /> : <span className="text-slate-400">—</span>}</td>
              <td className="py-1 text-[10px] font-semibold text-slate-500">{tr(STATUS_LABEL[status])}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" className="text-xs text-indigo-600 hover:text-indigo-800" onClick={() => setShowAll(!showAll)}>
        {showAll
          ? t('変化のあるクレームだけ表示', 'Show only changed claims')
          : t(`変化のないクレームも表示 (${rows.filter((r) => r.status === 'same').length})`, `Show unchanged claims too (${rows.filter((r) => r.status === 'same').length})`)}
      </button>
    </div>
  );
}
