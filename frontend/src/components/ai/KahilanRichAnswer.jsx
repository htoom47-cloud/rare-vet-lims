import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import { rarevetAiAPI } from '../../services/api';

const sar = (value) => Number(value || 0).toFixed(2);
const showMoney = (value) => (Number(value) ? sar(value) : '—');

const saveBlob = (blob, filename) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
};

const escapeHtml = (value) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;');

export default function KahilanRichAnswer({ data, onChoose }) {
  const { t, i18n } = useTranslation();
  const [busy, setBusy] = useState('');
  const [periodFrom, setPeriodFrom] = useState('');
  const [periodTo, setPeriodTo] = useState('');
  const statement = data?.statement;
  const choices = data?.choices?.items || [];
  const links = data?.links || [];
  const cards = Array.isArray(data?.cards) ? data.cards : [];
  const table = data?.table?.rows?.length ? data.table : null;
  const chart = data?.chart?.points?.length ? data.chart : null;
  if (!statement && !choices.length && !links.length && !cards.length && !table && !chart) return null;

  const download = async (kind) => {
    if (!statement?.customerId || busy) return;
    setBusy(kind);
    try {
      const params = {};
      if (statement.period?.from) params.from = statement.period.from;
      if (statement.period?.to) params.to = statement.period.to;
      const request = kind === 'pdf' ? rarevetAiAPI.statementPdf : rarevetAiAPI.statementExcel;
      const { data: blob } = await request(statement.customerId, params);
      saveBlob(blob, kind === 'pdf' ? 'customer-statement.pdf' : 'customer-statement.xls');
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('rarevetAi.chatFailed'));
    } finally {
      setBusy('');
    }
  };

  const preview = async () => {
    if (!statement?.customerId || busy) return;
    setBusy('preview');
    try {
      const params = { inline: '1' };
      if (statement.period?.from) params.from = statement.period.from;
      if (statement.period?.to) params.to = statement.period.to;
      const { data: blob } = await rarevetAiAPI.statementPdf(statement.customerId, params);
      const url = URL.createObjectURL(blob);
      const opened = window.open(url, '_blank');
      if (!opened) saveBlob(blob, 'customer-statement.pdf');
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('rarevetAi.chatFailed'));
    } finally {
      setBusy('');
    }
  };

  const applyPeriod = () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(periodFrom) || !/^\d{4}-\d{2}-\d{2}$/.test(periodTo)) return;
    onChoose?.(`كشف الحساب من ${periodFrom} إلى ${periodTo}`);
  };

  const printStatement = () => {
    if (!statement) return;
    const ar = i18n.language?.startsWith('ar');
    const side = (value) => (value === 'credit' ? (ar ? 'له' : 'credit') : value === 'due' ? (ar ? 'عليه' : 'due') : '');
    const rows = (statement.rows || []).map((row) => `<tr>
      <td>${escapeHtml(row.date)}</td>
      <td>${escapeHtml(ar ? row.description : (row.description_en || row.description))}</td>
      <td>${escapeHtml(row.samples ?? '')}</td>
      <td>${escapeHtml(showMoney(row.debit))}</td>
      <td>${escapeHtml(showMoney(row.credit))}</td>
      <td>${escapeHtml(`${sar(Math.abs(row.balance || 0))} ${side(row.side)}`)}</td>
    </tr>`).join('');
    const summary = statement.summary || {};
    const html = `<!DOCTYPE html><html lang="${ar ? 'ar' : 'en'}" dir="${ar ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><title>${escapeHtml(t('rarevetAi.printStatement'))}</title>
      <style>
        body { font-family: "Segoe UI", Tahoma, sans-serif; color: #5B3A29; margin: 24px; }
        h1 { font-size: 20px; margin: 0 0 8px; }
        table { width: 100%; border-collapse: collapse; margin-top: 16px; }
        th { background: #5B3A29; color: #F7F5F2; text-align: right; padding: 6px; font-size: 12px; }
        td { border-bottom: 1px solid #E7E0D6; padding: 6px; font-size: 12px; }
      </style></head><body>
      <h1>${escapeHtml(t('billing.financialStatement'))}</h1>
      <p>${escapeHtml(statement.customerName || '')}</p>
      <p>${escapeHtml(t('billing.total'))}: ${sar(summary.total_invoiced)} — ${escapeHtml(t('billing.paid'))}: ${sar(summary.total_paid)} — ${escapeHtml(t('billing.balanceDue'))}: ${sar(summary.balance_due)}</p>
      <table><thead><tr>
        <th>${escapeHtml(t('rarevetAi.statementDate'))}</th>
        <th>${escapeHtml(t('rarevetAi.statementDesc'))}</th>
        <th>${escapeHtml(t('rarevetAi.statementSamples'))}</th>
        <th>${escapeHtml(t('rarevetAi.statementDebit'))}</th>
        <th>${escapeHtml(t('rarevetAi.statementCredit'))}</th>
        <th>${escapeHtml(t('rarevetAi.statementBalance'))}</th>
      </tr></thead><tbody>${rows}</tbody></table>
      </body></html>`;
    const win = window.open('', '_blank', 'width=900,height=700');
    if (!win) {
      toast.error(t('rarevetAi.chatFailed'));
      return;
    }
    win.document.write(html);
    win.document.close();
    win.focus();
    win.print();
  };

  const buttonClass = 'rounded-lg bg-[#5B3A29] px-2 py-1 text-xs text-[#F7F5F2] disabled:opacity-50';

  return (
    <div className="mt-2 space-y-2">
      {!!choices.length && (
        <div className="flex flex-col gap-1">
          {choices.map((item, index) => (
            <button
              key={item.id}
              type="button"
              className="rounded-lg border border-[#E7E0D6] bg-white px-2 py-1 text-start text-xs dark:bg-card"
              onClick={() => onChoose?.(String(index + 1))}
            >
              {index + 1}. {item.name}{item.hint ? ` — ${item.hint}` : ''}
            </button>
          ))}
        </div>
      )}
      {!!cards.length && (
        <div className="flex flex-wrap gap-1">
          {cards.map((card) => (
            <div key={`${card.label}-${card.value}`} className="min-w-16 rounded-lg border border-[#E7E0D6] bg-white px-2 py-1 text-xs dark:bg-card">
              <div className="text-[10px] text-[#5B3A29]/70">{card.label}</div>
              <div className="font-medium text-[#5B3A29]">{card.value}</div>
            </div>
          ))}
        </div>
      )}
      {chart && (
        <div className="space-y-1">
          {chart.title && <p className="text-xs font-medium text-[#5B3A29]">{chart.title}</p>}
          {chart.points.map((point) => {
            const max = Math.max(...chart.points.map((item) => Number(item.value) || 0), 1);
            const width = Math.round(((Number(point.value) || 0) / max) * 100);
            return (
              <div key={point.label}>
                <div className="flex justify-between text-[11px] text-[#5B3A29]">
                  <span>{point.label}</span>
                  <span>{point.value}</span>
                </div>
                <div className="h-1.5 rounded bg-[#E7E0D6]">
                  <div className="h-1.5 rounded bg-[#C9A86A]" style={{ width: `${width}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      )}
      {table && (
        <div className="max-h-40 overflow-auto rounded-lg border border-[#E7E0D6]">
          <table className="min-w-full text-xs">
            <thead className="bg-[#5B3A29] text-[#F7F5F2]">
              <tr>
                {table.columns.map((column) => (
                  <th key={column} className="px-2 py-1 text-start font-medium">{column}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, index) => (
                <tr key={index} className="border-t border-[#E7E0D6]">
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex} className="px-2 py-1">{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!!links.length && (
        <div className="flex flex-wrap gap-1">
          {links.map((link) => (
            <Link key={`${link.type}-${link.href}`} to={link.href} className="rounded-full border border-[#C9A86A] px-2 py-0.5 text-xs text-[#5B3A29]">
              {link.label}
            </Link>
          ))}
        </div>
      )}
      {statement && (
        <div className="space-y-2">
          <div className="max-h-64 overflow-auto rounded-lg border border-[#E7E0D6]">
            <table className="min-w-full text-xs">
              <thead className="bg-[#5B3A29] text-[#F7F5F2]">
                <tr>
                  <th className="px-2 py-1 text-start font-medium">{t('rarevetAi.statementDate')}</th>
                  <th className="px-2 py-1 text-start font-medium">{t('rarevetAi.statementDesc')}</th>
                  <th className="px-2 py-1 text-start font-medium">{t('rarevetAi.statementSamples')}</th>
                  <th className="px-2 py-1 text-start font-medium">{t('rarevetAi.statementDebit')}</th>
                  <th className="px-2 py-1 text-start font-medium">{t('rarevetAi.statementCredit')}</th>
                  <th className="px-2 py-1 text-start font-medium">{t('rarevetAi.statementBalance')}</th>
                </tr>
              </thead>
              <tbody>
                {(statement.rows || []).map((row, index) => (
                  <tr key={`${row.doc}-${row.date}-${index}`} className="border-t border-[#E7E0D6]">
                    <td className="px-2 py-1">{row.date}</td>
                    <td className="px-2 py-1">{row.description}</td>
                    <td className="px-2 py-1">{row.samples ?? ''}</td>
                    <td className="px-2 py-1">{showMoney(row.debit)}</td>
                    <td className="px-2 py-1">{showMoney(row.credit)}</td>
                    <td className="px-2 py-1">{sar(Math.abs(row.balance || 0))} {row.side === 'credit' ? 'له' : row.side === 'due' ? 'عليه' : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <label className="text-[10px] text-[#5B3A29]">
              {t('rarevetAi.statementFrom')}
              <input type="date" value={periodFrom} onChange={(event) => setPeriodFrom(event.target.value)} className="ms-1 rounded border border-[#E7E0D6] px-1 py-0.5 text-xs" />
            </label>
            <label className="text-[10px] text-[#5B3A29]">
              {t('rarevetAi.statementTo')}
              <input type="date" value={periodTo} onChange={(event) => setPeriodTo(event.target.value)} className="ms-1 rounded border border-[#E7E0D6] px-1 py-0.5 text-xs" />
            </label>
            <button type="button" className={buttonClass} onClick={applyPeriod}>{t('rarevetAi.statementApplyPeriod')}</button>
          </div>
          <div className="flex flex-wrap gap-1">
            <button type="button" className={buttonClass} disabled={!!busy} onClick={() => download('pdf')}>{t('rarevetAi.downloadPdf')}</button>
            <button type="button" className={buttonClass} disabled={!!busy} onClick={preview}>{t('rarevetAi.previewStatement')}</button>
            <button type="button" className={buttonClass} disabled={!!busy} onClick={() => download('xls')}>{t('rarevetAi.downloadExcel')}</button>
            <button type="button" className={buttonClass} onClick={printStatement}>{t('rarevetAi.printStatement')}</button>
            <Link to={`/customers?id=${statement.customerId}`} className={buttonClass}>{t('rarevetAi.openAccount')}</Link>
          </div>
        </div>
      )}
    </div>
  );
}
