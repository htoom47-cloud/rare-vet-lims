import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import { rarevetAiAPI } from '../services/api';
import { useAuth } from '../context/AuthContext';
import PageHeader from '../components/ui/PageHeader';

const emptyKb = {
  title: '',
  content: '',
  category: 'general',
  knowledge_type: 'general',
  source_url: '',
  animal_types: '',
  test_codes: '',
  channel_scope: 'pro',
};

export default function AiManagement() {
  const { t } = useTranslation();
  const { hasPermission, user } = useAuth();
  const canManage = hasPermission('ai.pro.manage');
  const [settings, setSettings] = useState(null);
  const [usage, setUsage] = useState(null);
  const [knowledge, setKnowledge] = useState([]);
  const [kbForm, setKbForm] = useState(emptyKb);
  const [pdfFile, setPdfFile] = useState(null);
  const [saving, setSaving] = useState(false);
  const [qc, setQc] = useState(null);
  const [microForm, setMicroForm] = useState({ description: '', species: '' });
  const [microResult, setMicroResult] = useState('');
  const [microLoading, setMicroLoading] = useState(false);
  const [probe, setProbe] = useState(null);
  const [probing, setProbing] = useState(false);

  const load = async () => {
    if (!canManage) return;
    try {
      const [s, u, k, st] = await Promise.all([
        rarevetAiAPI.settings(),
        rarevetAiAPI.usage(),
        rarevetAiAPI.knowledge(),
        rarevetAiAPI.status().catch(() => null),
      ]);
      setSettings(s.data.data);
      setUsage(u.data.data);
      setKnowledge(k.data.data || []);
      if (st?.data?.data?.provider) {
        setProbe((prev) => prev || { ...st.data.data.provider, from: 'status' });
      }
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('rarevetAi.loadFailed'));
    }
  };

  useEffect(() => { load(); }, [canManage]);

  if (!canManage) {
    return <div className="card p-6 text-gray-500">{t('common.accessDenied')}</div>;
  }

  const saveSettings = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const { data } = await rarevetAiAPI.updateSettings({
        pro_enabled: !!(settings.db_pro_enabled ?? settings.pro_enabled),
        client_enabled: !!(settings.db_client_enabled ?? settings.client_enabled),
        model: settings.model,
        daily_limit_per_user: Number(settings.daily_limit_per_user),
        monthly_budget_usd: Number(settings.monthly_budget_usd),
        pro_system_prompt: settings.pro_system_prompt,
        client_system_prompt: settings.client_system_prompt,
        analysis_system_prompt: settings.analysis_system_prompt,
      });
      setSettings(data.data);
      toast.success(t('rarevetAi.settingsSaved'));
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('common.error'));
    } finally {
      setSaving(false);
    }
  };

  const addKnowledge = async (e) => {
    e.preventDefault();
    try {
      if (pdfFile) {
        const fd = new FormData();
        fd.append('file', pdfFile);
        Object.entries(kbForm).forEach(([k, v]) => {
          if (v != null && String(v).length) fd.append(k, v);
        });
        await rarevetAiAPI.uploadKnowledge(fd);
      } else {
        await rarevetAiAPI.createKnowledge(kbForm);
      }
      setKbForm(emptyKb);
      setPdfFile(null);
      toast.success(t('rarevetAi.knowledgeSaved'));
      load();
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('common.error'));
    }
  };

  if (!settings) return <p className="p-6 text-gray-500">{t('common.loading')}</p>;

  return (
    <div className="space-y-6">
      <PageHeader title={t('nav.rarevetAiManage')} subtitle={t('rarevetAi.manageSubtitle')} />

      <div className="card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">{t('rarevetAi.providerStatus')}</h2>
          <button
            type="button"
            className="btn-secondary text-sm"
            disabled={probing}
            onClick={async () => {
              setProbing(true);
              try {
                const { data } = await rarevetAiAPI.probeProvider();
                setProbe(data.data);
                toast.success(data.data?.ok ? t('rarevetAi.providerOk') : t('rarevetAi.providerFail'));
              } catch (err) {
                toast.error(err.response?.data?.error?.message || t('common.error'));
              } finally {
                setProbing(false);
              }
            }}
          >
            {probing ? t('common.loading') : t('rarevetAi.probeProvider')}
          </button>
        </div>
        <div className="flex flex-wrap gap-2 text-sm">
          <span className="card px-3 py-2">{t('rarevetAi.domainRestricted')}</span>
          <span className="card px-3 py-2">Provider: {settings.provider?.provider || probe?.provider || '—'}</span>
          <span className="card px-3 py-2">Tier: free</span>
          <span className="card px-3 py-2">OpenAI: {t('rarevetAi.openaiNotUsed')}</span>
          <span className="card px-3 py-2">ENV Pro: {settings.env_pro_flag ? 'ON' : 'OFF'}</span>
          <span className="card px-3 py-2">ENV Client: {settings.env_client_flag ? 'ON' : 'OFF'}</span>
          {probe && (
            <span className={`card px-3 py-2 ${probe.ok === false ? 'text-red-700' : 'text-emerald-700'}`}>
              Probe: {probe.ok === false ? `FAIL ${probe.error || ''}` : `OK ${probe.latency_ms != null ? `${probe.latency_ms}ms` : ''}`}
            </span>
          )}
        </div>
        {usage?.free_quota && (
          <p className="text-sm text-gray-600">
            {t('rarevetAi.freeQuota')}: {usage.free_quota.remaining}/{usage.free_quota.cap}
            {usage.free_quota.exhausted ? ` — ${t('rarevetAi.quotaExhausted')}` : ''}
            {' · '}{t('rarevetAi.noAutoBilling')}
          </p>
        )}
      </div>

      {usage && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div className="card p-4"><p className="text-xs text-gray-500">{t('rarevetAi.todayCalls')}</p><p className="text-xl font-bold">{usage.today.calls}</p></div>
          <div className="card p-4"><p className="text-xs text-gray-500">{t('rarevetAi.freeRemaining')}</p><p className="text-xl font-bold">{usage.free_quota?.remaining ?? '—'}</p></div>
          <div className="card p-4"><p className="text-xs text-gray-500">{t('rarevetAi.monthTokens')}</p><p className="text-xl font-bold">{usage.month.tokens}</p></div>
          <div className="card p-4"><p className="text-xs text-gray-500">{t('rarevetAi.analysesTotal')}</p><p className="text-xl font-bold">{usage.analyses_total}</p></div>
        </div>
      )}

      <form onSubmit={saveSettings} className="card p-4 space-y-3">
        <h2 className="font-semibold">{t('rarevetAi.settingsTitle')}</h2>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={!!(settings.db_pro_enabled ?? settings.pro_enabled)}
            onChange={(e) => setSettings({ ...settings, db_pro_enabled: e.target.checked, pro_enabled: e.target.checked })}
          />
          {t('rarevetAi.enablePro')}
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={!!(settings.db_client_enabled ?? settings.client_enabled)}
            onChange={(e) => setSettings({ ...settings, db_client_enabled: e.target.checked, client_enabled: e.target.checked })}
          />
          {t('rarevetAi.enableClient')}
        </label>
        <label className="block text-sm">
          <span className="text-gray-500">{t('rarevetAi.model')}</span>
          <input className="input-field mt-1" value={settings.model || ''} onChange={(e) => setSettings({ ...settings, model: e.target.value })} />
        </label>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <label className="block text-sm">
            <span className="text-gray-500">{t('rarevetAi.dailyLimit')}</span>
            <input type="number" className="input-field mt-1" value={settings.daily_limit_per_user || 50} onChange={(e) => setSettings({ ...settings, daily_limit_per_user: e.target.value })} />
          </label>
          <label className="block text-sm">
            <span className="text-gray-500">{t('rarevetAi.monthlyBudget')}</span>
            <input type="number" step="0.01" className="input-field mt-1" value={settings.monthly_budget_usd || 100} onChange={(e) => setSettings({ ...settings, monthly_budget_usd: e.target.value })} />
          </label>
        </div>
        <label className="block text-sm">
          <span className="text-gray-500">{t('rarevetAi.proPrompt')}</span>
          <textarea className="input-field mt-1 min-h-[100px]" value={settings.pro_system_prompt || ''} onChange={(e) => setSettings({ ...settings, pro_system_prompt: e.target.value })} />
        </label>
        <label className="block text-sm">
          <span className="text-gray-500">{t('rarevetAi.clientPrompt')}</span>
          <textarea className="input-field mt-1 min-h-[100px]" value={settings.client_system_prompt || ''} onChange={(e) => setSettings({ ...settings, client_system_prompt: e.target.value })} />
        </label>
        <label className="block text-sm">
          <span className="text-gray-500">{t('rarevetAi.analysisPrompt')}</span>
          <textarea className="input-field mt-1 min-h-[100px]" value={settings.analysis_system_prompt || ''} onChange={(e) => setSettings({ ...settings, analysis_system_prompt: e.target.value })} />
        </label>
        <button type="submit" className="btn-primary" disabled={saving}>{saving ? t('common.loading') : t('common.save')}</button>
      </form>

      {user?.features?.rarevetAiPro && (
        <div className="card p-4 space-y-3">
          <div className="flex flex-wrap gap-2 items-center justify-between">
            <h2 className="font-semibold">{t('rarevetAi.qcSummary')}</h2>
            <button
              type="button"
              className="btn-secondary text-sm"
              onClick={async () => {
                try {
                  const { data } = await rarevetAiAPI.qcSummary({ limit: 20 });
                  setQc(data.data);
                } catch (err) {
                  toast.error(err.response?.data?.error?.message || t('common.error'));
                }
              }}
            >
              Refresh
            </button>
          </div>
          {qc && (
            <p className="text-sm text-gray-600">
              total {qc.summary?.total} · pass {qc.summary?.pass} · fail {qc.summary?.fail}
            </p>
          )}
          <h2 className="font-semibold pt-2">{t('rarevetAi.microscopyAssist')}</h2>
          <textarea
            className="input-field min-h-[80px]"
            placeholder={t('rarevetAi.knowledgeContent')}
            value={microForm.description}
            onChange={(e) => setMicroForm({ ...microForm, description: e.target.value })}
          />
          <input
            className="input-field"
            placeholder="Species"
            value={microForm.species}
            onChange={(e) => setMicroForm({ ...microForm, species: e.target.value })}
          />
          <button
            type="button"
            className="btn-secondary"
            disabled={microLoading || !microForm.description.trim()}
            onClick={async () => {
              setMicroLoading(true);
              try {
                const { data } = await rarevetAiAPI.microscopyAssist(microForm);
                setMicroResult(data.data?.content || '');
              } catch (err) {
                toast.error(err.response?.data?.error?.message || t('common.error'));
              } finally {
                setMicroLoading(false);
              }
            }}
          >
            {microLoading ? t('common.loading') : t('rarevetAi.microscopyAssist')}
          </button>
          {microResult && <p className="text-sm whitespace-pre-wrap border rounded-lg p-3">{microResult}</p>}
        </div>
      )}

      <form onSubmit={addKnowledge} className="card p-4 space-y-3">
        <h2 className="font-semibold">{t('rarevetAi.knowledgeTitle')}</h2>
        <p className="text-xs text-gray-500">{t('rarevetAi.knowledgeApprovalHint')}</p>
        <input className="input-field" placeholder={t('rarevetAi.knowledgeTitleField')} value={kbForm.title} onChange={(e) => setKbForm({ ...kbForm, title: e.target.value })} required />
        <textarea className="input-field min-h-[120px]" placeholder={t('rarevetAi.knowledgeContent')} value={kbForm.content} onChange={(e) => setKbForm({ ...kbForm, content: e.target.value })} />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <label className="block text-sm">
            <span className="text-gray-500">{t('rarevetAi.knowledgeType')}</span>
            <select className="input-field mt-1" value={kbForm.knowledge_type} onChange={(e) => setKbForm({ ...kbForm, knowledge_type: e.target.value, category: e.target.value })}>
              <option value="general">general</option>
              <option value="protocol">protocol</option>
              <option value="reference">reference</option>
              <option value="sop">sop</option>
            </select>
          </label>
          <label className="block text-sm">
            <span className="text-gray-500">{t('rarevetAi.knowledgePdf')}</span>
            <input type="file" accept="application/pdf,.pdf" className="input-field mt-1" onChange={(e) => setPdfFile(e.target.files?.[0] || null)} />
          </label>
        </div>
        <input className="input-field" placeholder={t('rarevetAi.animalTypes')} value={kbForm.animal_types} onChange={(e) => setKbForm({ ...kbForm, animal_types: e.target.value })} />
        <input className="input-field" placeholder={t('rarevetAi.testCodes')} value={kbForm.test_codes} onChange={(e) => setKbForm({ ...kbForm, test_codes: e.target.value })} />
        <input className="input-field" placeholder={t('rarevetAi.knowledgeSource')} value={kbForm.source_url} onChange={(e) => setKbForm({ ...kbForm, source_url: e.target.value })} />
        <button type="submit" className="btn-secondary">{t('rarevetAi.addKnowledge')}</button>
        <ul className="text-sm space-y-2 max-h-80 overflow-y-auto">
          {knowledge.map((k) => (
            <li key={k.id} className="border rounded-lg p-2 space-y-1">
              <div className="flex justify-between gap-2">
                <div>
                  <p className="font-medium">{k.title}</p>
                  <p className="text-xs text-gray-500">
                    {k.knowledge_type || k.category}
                    {' · '}
                    {k.is_approved ? t('rarevetAi.approved') : t('rarevetAi.pendingApproval')}
                    {' · '}
                    {k.is_active ? 'ON' : 'OFF'}
                  </p>
                  <p className="text-xs text-gray-500 line-clamp-2">{k.content}</p>
                </div>
                <div className="flex flex-col gap-1 shrink-0">
                  {!k.is_approved && (
                    <button type="button" className="text-emerald-700 text-xs" onClick={async () => { await rarevetAiAPI.approveKnowledge(k.id); load(); }}>{t('rarevetAi.approve')}</button>
                  )}
                  <button type="button" className="text-amber-700 text-xs" onClick={async () => { await rarevetAiAPI.setKnowledgeActive(k.id, !k.is_active); load(); }}>
                    {k.is_active ? t('rarevetAi.deactivate') : t('rarevetAi.activate')}
                  </button>
                  <button type="button" className="text-red-600 text-xs" onClick={async () => { await rarevetAiAPI.deleteKnowledge(k.id); load(); }}>{t('common.delete')}</button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      </form>
    </div>
  );
}
