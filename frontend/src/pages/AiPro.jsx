import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import {
  AlertTriangle, ArrowDown, ArrowUp, ClipboardList, Copy, FlaskConical,
  Loader2, Paperclip, Pencil, Plus, Search, Send, Sparkles, Trash2, X,
} from 'lucide-react';
import {
  animalsAPI, customersAPI, rarevetAiAPI, reportsAPI, samplesAPI,
} from '../services/api';
import { useAuth } from '../context/AuthContext';
import { speciesLabel } from '../utils/speciesLabels';
import KahilanRichAnswer from '../components/ai/KahilanRichAnswer';

const GOLD = 'text-[#C9A86A]';
const BROWN_BTN = 'inline-flex items-center justify-center gap-2 rounded-xl bg-[#5B3A29] px-4 py-2.5 text-sm font-medium text-[#F7F5F2] shadow-sm transition hover:bg-[#4a3122] disabled:cursor-not-allowed disabled:opacity-50';

const customerName = (row) => row?.full_name_ar || row?.full_name || row?.customer_name || '';
const animalName = (row, isAr) => {
  if (!row) return '';
  const tag = row.name_tag || row.animal_name || row.animal_code || '';
  const species = speciesLabel(row.animal_type, isAr);
  return [tag, species].filter(Boolean).join(' — ');
};

const bulletLines = (text) => String(text || '')
  .split(/\n+/)
  .flatMap((line) => line.split(/\s*[•·]\s*/))
  .map((line) => line.replace(/^[-–]\s*/, '').trim())
  .filter(Boolean);

const rangeText = (ref) => {
  if (!ref) return '—';
  if (ref.text) return ref.text;
  const min = ref.min ?? ref.min_value;
  const max = ref.max ?? ref.max_value;
  if (min != null && max != null) return `${min} – ${max}`;
  if (min != null) return `≥ ${min}`;
  if (max != null) return `≤ ${max}`;
  return '—';
};

const assessmentOf = (row, t) => {
  const flag = String(row.flag || '').toUpperCase();
  if (row.is_critical || flag === 'HH' || flag === 'LL' || flag === 'C' || flag === 'CRITICAL') {
    return { label: t('rarevetAi.flagCritical'), tone: 'critical' };
  }
  if (flag === 'H' || flag === 'HIGH' || flag === 'A') {
    return { label: t('rarevetAi.flagHigh'), tone: 'high', arrow: 'up' };
  }
  if (flag === 'L' || flag === 'LOW') {
    return { label: t('rarevetAi.flagLow'), tone: 'low', arrow: 'down' };
  }
  const empty = row.value == null || String(row.value).trim() === '' || row.value === '—';
  if (empty) return { label: '—', tone: 'empty' };
  return { label: t('rarevetAi.flagNormal'), tone: 'normal' };
};

const TONE = {
  high: 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-200',
  low: 'bg-sky-100 text-sky-700 dark:bg-sky-950/60 dark:text-sky-200',
  critical: 'bg-red-200 text-red-800 dark:bg-red-950/70 dark:text-red-100',
  normal: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200',
  empty: 'text-muted-foreground',
};

const resultRows = (context, isAr) => {
  const rows = [];
  for (const panel of context?.panels || []) {
    const panelName = isAr
      ? (panel.test_name_ar || panel.test_name || panel.test_code)
      : (panel.test_name || panel.test_name_ar || panel.test_code);
    const values = panel.values || [];
    if (!values.length) {
      rows.push({
        key: panel.test_code || panelName,
        name: panelName,
        value: '—',
        unit: '',
        reference: null,
        flag: '',
      });
      continue;
    }
    values.forEach((value, index) => {
      const name = isAr
        ? (value.name_ar || value.name || panelName)
        : (value.name || value.name_ar || panelName);
      rows.push({
        key: `${panel.test_code || panelName}-${value.code || index}`,
        name,
        value: value.value ?? '—',
        unit: value.unit || value.reference?.unit || '',
        reference: value.reference,
        flag: value.flag,
        is_critical: value.is_critical,
      });
    });
  }
  return rows;
};

const formatWhen = (iso, language) => {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const locale = language?.startsWith('ar') ? 'ar' : 'en';
  const time = date.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' });
  const today = new Date();
  if (date.toDateString() === today.toDateString()) {
    return locale === 'ar' ? `اليوم، ${time}` : `Today, ${time}`;
  }
  const day = date.toLocaleDateString(locale, { day: 'numeric', month: 'long' });
  return locale === 'ar' ? `${day}، ${time}` : `${day}, ${time}`;
};

async function attachmentText(files, isAr) {
  const parts = [];
  for (const file of files) {
    const textFile = file.type.startsWith('text/') || /\.(txt|csv|json)$/i.test(file.name);
    if (textFile && file.size <= 100000) {
      const body = await file.text();
      parts.push(`[${file.name}]\n${body.slice(0, 2000)}`);
    } else if (file.type.startsWith('image/')) {
      parts.push(isAr
        ? `[مرفق صورة: ${file.name}] لم يُرسل محتوى الصورة إلى النموذج.`
        : `[Image attached: ${file.name}] The image pixels were not sent to the model.`);
    } else {
      parts.push(`[${file.name}]`);
    }
  }
  return parts.join('\n');
}

function CardBlock({ icon: Icon, title, text, empty }) {
  const lines = bulletLines(text);
  return (
    <section className="rounded-2xl border border-[#E7E0D6] bg-white p-4 shadow-sm dark:border-border dark:bg-card">
      <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold">
        <Icon size={16} className={GOLD} />
        {title}
      </h3>
      {lines.length ? (
        <ul className="space-y-1.5 text-sm leading-6 text-foreground/90">
          {lines.map((line) => <li key={line}>• {line}</li>)}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">{empty}</p>
      )}
    </section>
  );
}

export default function AiPro() {
  const { t, i18n } = useTranslation();
  const { hasPermission, user } = useAuth();
  const enabled = !!user?.features?.rarevetAiPro && hasPermission('ai.pro.use');
  const isAr = i18n.language?.startsWith('ar');
  const language = isAr ? 'ar' : 'en';

  const [conversations, setConversations] = useState([]);
  const [chatQuery, setChatQuery] = useState('');
  const [activeId, setActiveId] = useState('');
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState('');
  const [files, setFiles] = useState([]);
  const [sending, setSending] = useState(false);
  const [loadingChat, setLoadingChat] = useState(false);
  const [editingId, setEditingId] = useState('');
  const [editTitle, setEditTitle] = useState('');

  const [customerQuery, setCustomerQuery] = useState('');
  const [customers, setCustomers] = useState([]);
  const [customerId, setCustomerId] = useState('');
  const [animals, setAnimals] = useState([]);
  const [animalId, setAnimalId] = useState('');
  const [sampleQuery, setSampleQuery] = useState('');
  const [sampleOptions, setSampleOptions] = useState([]);
  const [sample, setSample] = useState(null);
  const [context, setContext] = useState(null);
  const [analysis, setAnalysis] = useState(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [savingComment, setSavingComment] = useState(false);
  const [customerOpen, setCustomerOpen] = useState(false);
  const [sampleOpen, setSampleOpen] = useState(false);

  const loadList = useCallback(async () => {
    if (!enabled) return;
    try {
      const { data } = await rarevetAiAPI.conversations();
      setConversations(data.data || []);
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('rarevetAi.loadFailed'));
    }
  }, [enabled, t]);

  useEffect(() => { loadList(); }, [loadList]);

  useEffect(() => {
    if (!enabled) return undefined;
    const q = customerQuery.trim();
    if (q.length < 2) {
      setCustomers([]);
      return undefined;
    }
    const timer = setTimeout(async () => {
      try {
        const { data } = await customersAPI.list({ search: q, limit: 8 });
        setCustomers(data.data || []);
      } catch {
        setCustomers([]);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [customerQuery, enabled]);

  useEffect(() => {
    if (!enabled) return undefined;
    const q = sampleQuery.trim();
    if (q.length < 2 || (sample && q === sample.sample_code)) {
      setSampleOptions([]);
      return undefined;
    }
    const timer = setTimeout(async () => {
      try {
        const { data } = await samplesAPI.list({ search: q, limit: 8 });
        setSampleOptions(data.data || []);
      } catch {
        setSampleOptions([]);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [sampleQuery, sample, enabled]);

  const visibleChats = useMemo(() => {
    const q = chatQuery.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter((row) => String(row.title || '').toLowerCase().includes(q));
  }, [chatQuery, conversations]);

  const rows = useMemo(() => resultRows(context, isAr), [context, isAr]);
  const sectionIdle = !sample
    ? t('rarevetAi.noSample')
    : analysis
      ? t('rarevetAi.sectionEmpty')
      : t('rarevetAi.pressAnalyze');
  const species = speciesLabel(sample?.animal_type || context?.animal?.animal_type, isAr);
  const summaryText = analysis?.clinical_summary || analysis?.laboratory_interpretation || '';
  const busy = sending || analyzing;

  const loadSampleWorkspace = async (row) => {
    setSample(row);
    setSampleQuery(row.sample_code || '');
    setSampleOptions([]);
    setSampleOpen(false);
    setCustomerId(row.customer_id || '');
    setCustomerQuery(row.customer_name || '');
    setCustomerOpen(false);
    setAnimalId(row.animal_id || '');
    setContext(null);
    setAnalysis(null);
    if (row.customer_id) {
      try {
        setAnimals(await animalsAPI.listByOwner(row.customer_id));
      } catch {
        setAnimals([]);
      }
    }
    try {
      const [{ data: ctx }, { data: saved }] = await Promise.all([
        rarevetAiAPI.sampleContext(row.id),
        rarevetAiAPI.listAnalyses(row.id),
      ]);
      setContext(ctx.data || null);
      setAnalysis((saved.data || [])[0] || null);
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('rarevetAi.loadFailed'));
    }
  };

  const chooseCustomer = async (row) => {
    setCustomerId(row.id);
    setCustomerQuery(customerName(row));
    setCustomers([]);
    setCustomerOpen(false);
    setAnimalId('');
    setSample(null);
    setSampleQuery('');
    setContext(null);
    setAnalysis(null);
    try {
      setAnimals(await animalsAPI.listByOwner(row.id));
    } catch (err) {
      setAnimals([]);
      toast.error(err.response?.data?.error?.message || t('rarevetAi.loadFailed'));
    }
  };

  const openConversation = async (id) => {
    setActiveId(id);
    setEditingId('');
    setLoadingChat(true);
    try {
      const { data } = await rarevetAiAPI.getConversation(id);
      const payload = data.data || {};
      setMessages(payload.messages || []);
      const sampleId = payload.conversation?.sample_id;
      if (sampleId && sampleId !== sample?.id) {
        const { data: sampleRes } = await samplesAPI.get(sampleId);
        if (sampleRes.data) await loadSampleWorkspace(sampleRes.data);
      }
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('rarevetAi.loadFailed'));
    } finally {
      setLoadingChat(false);
    }
  };

  const newChat = async () => {
    try {
      const { data } = await rarevetAiAPI.createConversation({
        sample_id: sample?.id || null,
        language,
      });
      setActiveId(data.data.id);
      setMessages([]);
      setDraft('');
      setFiles([]);
      await loadList();
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('rarevetAi.loadFailed'));
    }
  };

  const renameChat = async (id) => {
    const title = editTitle.trim();
    if (!title) return;
    try {
      await rarevetAiAPI.updateConversation(id, { title });
      setEditingId('');
      toast.success(t('rarevetAi.renamed'));
      await loadList();
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('rarevetAi.loadFailed'));
    }
  };

  const removeChat = async (id) => {
    if (!window.confirm(t('rarevetAi.confirmDeleteChat'))) return;
    try {
      await rarevetAiAPI.deleteConversation(id);
      if (activeId === id) {
        setActiveId('');
        setMessages([]);
      }
      toast.success(t('rarevetAi.deleted'));
      await loadList();
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('rarevetAi.loadFailed'));
    }
  };

  const analyze = async () => {
    if (!sample?.id) {
      toast.error(t('rarevetAi.noSample'));
      return;
    }
    setAnalyzing(true);
    try {
      const { data } = await rarevetAiAPI.analyzeSample(sample.id, { language });
      setAnalysis(data.data);
      if (activeId) {
        await rarevetAiAPI.updateConversation(activeId, { sample_id: sample.id });
        await loadList();
      }
      toast.success(t('rarevetAi.analysisReady'));
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('rarevetAi.analysisFailed'));
    } finally {
      setAnalyzing(false);
    }
  };

  const copyComment = async () => {
    const comment = analysis?.suggested_report_comment || '';
    if (!comment) {
      toast.error(t('rarevetAi.noComment'));
      return;
    }
    try {
      await navigator.clipboard.writeText(comment);
      toast.success(t('rarevetAi.commentCopied'));
    } catch (err) {
      toast.error(err?.message || t('rarevetAi.loadFailed'));
    }
  };

  const addCommentToReport = async () => {
    const comment = analysis?.suggested_report_comment || '';
    if (!comment) {
      toast.error(t('rarevetAi.noComment'));
      return;
    }
    if (!sample?.latest_report_id) {
      toast.error(t('rarevetAi.noReportYet'));
      return;
    }
    if (!window.confirm(t('rarevetAi.addCommentConfirm'))) return;
    setSavingComment(true);
    try {
      await reportsAPI.updateNotes(sample.latest_report_id, { ai_interpretation: comment });
      toast.success(t('rarevetAi.commentSaved'));
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('rarevetAi.loadFailed'));
    } finally {
      setSavingComment(false);
    }
  };

  const submitChat = async (typed, attached = []) => {
    if ((!typed && !attached.length) || sending) return;
    setSending(true);
    try {
      const note = attached.length ? await attachmentText(attached, isAr) : '';
      const message = [typed, note].filter(Boolean).join('\n\n');
      let id = activeId;
      if (!id) {
        const { data } = await rarevetAiAPI.createConversation({
          sample_id: sample?.id || null,
          title: typed.slice(0, 80) || sample?.sample_code || null,
          language,
        });
        id = data.data.id;
        setActiveId(id);
      } else if (sample?.id) {
        await rarevetAiAPI.updateConversation(id, { sample_id: sample.id });
      }
      setDraft('');
      setFiles([]);
      setMessages((prev) => [...prev, { id: `local-${Date.now()}`, role: 'user', content: message }]);
      const { data } = await rarevetAiAPI.sendMessage(id, { message, language });
      setMessages((prev) => [...prev, data.data]);
      await loadList();
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('rarevetAi.chatFailed'));
    } finally {
      setSending(false);
    }
  };

  const send = (event) => {
    event.preventDefault();
    return submitChat(draft.trim(), files);
  };

  if (!enabled) {
    return (
      <div className="card p-8 text-center text-muted-foreground">
        {t('rarevetAi.proDisabled')}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <header className="page-header">
        <div className="flex min-w-0 flex-wrap items-center gap-4">
          <img
            src="/kahilan-badge.png"
            alt="كحيلان في خدمتك"
            className="h-20 w-auto shrink-0 sm:h-24"
          />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="page-title">{t('rarevetAi.pageTitle')}</h1>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[#C9A86A]/50 bg-[#C9A86A]/15 px-3 py-1 text-sm font-semibold text-[#8A6A32] dark:text-[#C9A86A]">
                <Sparkles size={14} className={GOLD} />
                RareVet AI Pro
              </span>
            </div>
            <p className="page-subtitle max-w-3xl">{t('rarevetAi.pageSubtitle')}</p>
          </div>
        </div>
      </header>

      <div className="flex flex-col gap-4 lg:flex-row" dir="ltr">
        <aside
          dir={isAr ? 'rtl' : 'ltr'}
          className="rounded-2xl border border-[#E7E0D6] bg-white p-3 shadow-sm dark:border-border dark:bg-card lg:w-[18%] lg:min-w-[210px] lg:shrink-0"
        >
          <h2 className="mb-3 flex items-center gap-2 px-1 text-sm font-semibold">
            {t('rarevetAi.historyTitle')}
          </h2>
          <button type="button" className={`${BROWN_BTN} mb-3 w-full`} onClick={newChat}>
            <Plus size={16} />
            {t('rarevetAi.newChat')}
          </button>
          <div className="relative mb-3">
            <Search size={15} className={`pointer-events-none absolute top-1/2 -translate-y-1/2 start-3 ${GOLD}`} />
            <input
              className="input-field h-10 bg-[#F7F5F2] ps-9 dark:bg-muted"
              value={chatQuery}
              onChange={(e) => setChatQuery(e.target.value)}
              placeholder={t('rarevetAi.searchChats')}
            />
          </div>
          <div className="max-h-72 space-y-1 overflow-y-auto lg:max-h-[calc(100vh-18rem)]">
            {visibleChats.map((row) => (
              <div
                key={row.id}
                className={`group rounded-xl border px-2.5 py-2 ${
                  activeId === row.id
                    ? 'border-[#C9A86A]/50 bg-[#F7F5F2] dark:bg-muted'
                    : 'border-transparent hover:bg-[#F7F5F2] dark:hover:bg-muted'
                }`}
              >
                {editingId === row.id ? (
                  <form
                    onSubmit={(e) => { e.preventDefault(); renameChat(row.id); }}
                    className="flex gap-1"
                  >
                    <input
                      className="input-field h-8 flex-1 text-sm"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      autoFocus
                    />
                    <button type="submit" className="icon-btn" aria-label={t('rarevetAi.renameChat')}>
                      <Send size={14} />
                    </button>
                  </form>
                ) : (
                  <div className="flex items-start gap-1">
                    <button type="button" className="min-w-0 flex-1 text-start" onClick={() => openConversation(row.id)}>
                      <span className="block truncate text-sm font-medium">{row.title || t('nav.rarevetAiPro')}</span>
                      <span className="mt-0.5 block text-xs text-muted-foreground">
                        {formatWhen(row.updated_at || row.created_at, i18n.language)}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="icon-btn opacity-70 lg:opacity-0 lg:group-hover:opacity-100"
                      aria-label={t('rarevetAi.renameChat')}
                      onClick={() => { setEditingId(row.id); setEditTitle(row.title || ''); }}
                    >
                      <Pencil size={13} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn text-rose-700 opacity-70 lg:opacity-0 lg:group-hover:opacity-100"
                      aria-label={t('rarevetAi.deleteChat')}
                      onClick={() => removeChat(row.id)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                )}
              </div>
            ))}
            {!visibleChats.length && (
              <p className="px-2 py-4 text-center text-xs text-muted-foreground">{t('rarevetAi.historyEmpty')}</p>
            )}
          </div>
        </aside>

        <section
          dir={isAr ? 'rtl' : 'ltr'}
          className="flex min-w-0 flex-1 flex-col gap-4"
        >
          <div className="rounded-2xl border border-[#E7E0D6] bg-white p-4 shadow-sm dark:border-border dark:bg-card">
            <h2 className="mb-3 flex items-center gap-2 text-base font-semibold">
              <FlaskConical size={18} className={GOLD} />
              {t('rarevetAi.workspaceTitle')}
            </h2>
            <div className="flex flex-wrap items-end gap-3">
              <button type="button" className={`${BROWN_BTN} h-11`} onClick={analyze} disabled={analyzing || !sample}>
                {analyzing ? <Loader2 size={16} className="animate-spin" /> : <Sparkles size={16} className="text-[#C9A86A]" />}
                {analyzing ? t('rarevetAi.analyzing') : t('rarevetAi.analyzeResults')}
              </button>

              <label className="min-w-[180px] flex-1 text-xs text-muted-foreground">
                {t('rarevetAi.pickCustomer')}
                <div className="relative mt-1">
                  <input
                    className="input-field bg-[#F7F5F2] dark:bg-muted"
                    value={customerQuery}
                    onChange={(e) => { setCustomerQuery(e.target.value); setCustomerId(''); setCustomerOpen(true); }}
                    onFocus={() => setCustomerOpen(true)}
                    onBlur={() => setTimeout(() => setCustomerOpen(false), 180)}
                    placeholder={t('rarevetAi.pickCustomer')}
                  />
                  {customerOpen && customers.length > 0 && (
                    <ul className="absolute z-20 mt-1 max-h-48 w-full overflow-y-auto rounded-xl border bg-card shadow-lg">
                      {customers.map((row) => (
                        <li key={row.id}>
                          <button
                            type="button"
                            className="w-full px-3 py-2 text-start text-sm hover:bg-[#F7F5F2] dark:hover:bg-muted"
                            onClick={() => chooseCustomer(row)}
                          >
                            {customerName(row)}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </label>

              <label className="min-w-[160px] flex-1 text-xs text-muted-foreground">
                {t('rarevetAi.pickAnimal')}
                <select
                  className="input-field mt-1 bg-[#F7F5F2] dark:bg-muted"
                  value={animalId}
                  onChange={(e) => {
                    setAnimalId(e.target.value);
                    setSample(null);
                    setSampleQuery('');
                    setContext(null);
                    setAnalysis(null);
                  }}
                >
                  <option value="">{t('rarevetAi.pickAnimal')}</option>
                  {animals.map((row) => (
                    <option key={row.id} value={row.id}>{animalName(row, isAr)}</option>
                  ))}
                </select>
              </label>

              <label className="min-w-[180px] flex-1 text-xs text-muted-foreground">
                {t('rarevetAi.sampleNumber')}
                <div className="relative mt-1">
                  <FlaskConical size={15} className={`pointer-events-none absolute top-1/2 -translate-y-1/2 start-3 ${GOLD}`} />
                  <input
                    className="input-field bg-[#F7F5F2] ps-9 dark:bg-muted"
                    value={sampleQuery}
                    onChange={(e) => { setSampleQuery(e.target.value); setSampleOpen(true); }}
                    onFocus={() => setSampleOpen(true)}
                    onBlur={() => setTimeout(() => setSampleOpen(false), 180)}
                    placeholder={t('rarevetAi.searchSample')}
                  />
                  {sampleOpen && sampleOptions.length > 0 && (
                    <ul className="absolute z-20 mt-1 max-h-48 w-full overflow-y-auto rounded-xl border bg-card shadow-lg">
                      {sampleOptions.map((row) => (
                        <li key={row.id}>
                          <button
                            type="button"
                            className="w-full px-3 py-2 text-start text-sm hover:bg-[#F7F5F2] dark:hover:bg-muted"
                            onClick={() => loadSampleWorkspace(row)}
                          >
                            {row.sample_code}
                            {row.animal_type ? ` — ${speciesLabel(row.animal_type, isAr)}` : ''}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </label>
            </div>
          </div>

          {analysis && sample && (
            <p className="px-1 text-sm text-muted-foreground">
              {t('rarevetAi.analyzedIntro', {
                code: sample.sample_code || context?.sample?.sample_code || '',
                species: species || '—',
              })}
            </p>
          )}

          <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
            <CardBlock icon={ClipboardList} title={t('rarevetAi.resultsSummary')} text={summaryText} empty={sectionIdle} />
            <CardBlock icon={AlertTriangle} title={t('rarevetAi.abnormalResults')} text={analysis?.abnormal_findings} empty={sectionIdle} />
            <CardBlock icon={FlaskConical} title={t('rarevetAi.suggestedTests')} text={analysis?.recommended_additional_tests} empty={sectionIdle} />
          </div>

          <div className="overflow-hidden rounded-2xl border border-[#E7E0D6] bg-white shadow-sm dark:border-border dark:bg-card">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <thead className="bg-[#F7F5F2] text-muted-foreground dark:bg-muted">
                  <tr>
                    <th className="px-4 py-3 text-start font-medium">{t('rarevetAi.testName')}</th>
                    <th className="px-4 py-3 text-start font-medium">{t('rarevetAi.resultValue')}</th>
                    <th className="px-4 py-3 text-start font-medium">{t('rarevetAi.unit')}</th>
                    <th className="px-4 py-3 text-start font-medium">{t('rarevetAi.referenceRange')}</th>
                    <th className="px-4 py-3 text-start font-medium">{t('rarevetAi.assessment')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const mark = assessmentOf(row, t);
                    return (
                      <tr key={row.key} className="border-t border-[#E7E0D6] dark:border-border">
                        <td className="px-4 py-3">{row.name}</td>
                        <td className="px-4 py-3 font-medium">{row.value}</td>
                        <td className="px-4 py-3 text-muted-foreground">{row.unit || '—'}</td>
                        <td className="px-4 py-3 text-muted-foreground">{rangeText(row.reference)}</td>
                        <td className="px-4 py-3">
                          {mark.tone === 'empty' ? '—' : (
                            <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold ${TONE[mark.tone]}`}>
                              {mark.arrow === 'up' && <ArrowUp size={12} />}
                              {mark.arrow === 'down' && <ArrowDown size={12} />}
                              {mark.label}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {!rows.length && (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-muted-foreground">
                        {sample ? t('rarevetAi.noResults') : t('rarevetAi.noSample')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <section className="rounded-2xl border border-[#E7E0D6] bg-[#FBF8F3] p-4 dark:border-border dark:bg-muted/30">
            <h3 className="mb-2 text-sm font-semibold">{t('rarevetAi.suggestedComment')}</h3>
            <p className="whitespace-pre-wrap text-sm leading-7">
              {analysis?.suggested_report_comment || t('rarevetAi.noComment')}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" className="btn-secondary text-sm" onClick={copyComment} disabled={!analysis?.suggested_report_comment}>
                <Copy size={14} className={GOLD} />
                {t('rarevetAi.copySuggestedComment')}
              </button>
              <button type="button" className={`${BROWN_BTN} text-sm`} onClick={addCommentToReport} disabled={savingComment || !analysis?.suggested_report_comment}>
                {savingComment ? <Loader2 size={14} className="animate-spin" /> : <ClipboardList size={14} />}
                {t('rarevetAi.addCommentToReport')}
              </button>
            </div>
          </section>

          <div className="mt-auto rounded-2xl border border-[#E7E0D6] bg-white p-3 shadow-sm dark:border-border dark:bg-card">
            <div className={`mb-3 space-y-2 overflow-y-auto ${messages.some((row) => row.structured_json?.statement) ? 'max-h-[28rem]' : 'max-h-48'}`}>
              {loadingChat && <p className="text-sm text-muted-foreground">{t('rarevetAi.processing')}</p>}
              {messages.map((row) => (
                <div
                  key={row.id}
                  className={`rounded-xl px-3 py-2 text-sm ${
                    row.role === 'user'
                      ? 'ms-8 whitespace-pre-wrap bg-[#5B3A29] text-[#F7F5F2]'
                      : 'me-8 bg-[#F7F5F2] text-foreground dark:bg-muted'
                  }`}
                >
                  <p className="whitespace-pre-wrap">{row.content}</p>
                  {row.role === 'assistant' && (
                    <KahilanRichAnswer data={row.structured_json} onChoose={(text) => submitChat(text)} />
                  )}
                </div>
              ))}
            </div>
            {!!files.length && (
              <div className="mb-2 flex flex-wrap gap-2">
                {files.map((file) => (
                  <span key={`${file.name}-${file.size}`} className="inline-flex items-center gap-1 rounded-full bg-[#F7F5F2] px-2 py-1 text-xs dark:bg-muted">
                    {file.name}
                    <button type="button" aria-label={file.name} onClick={() => setFiles((prev) => prev.filter((item) => item !== file))}>
                      <X size={12} />
                    </button>
                  </span>
                ))}
              </div>
            )}
            {busy && (
              <p className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 size={13} className="animate-spin text-[#C9A86A]" />
                {t('rarevetAi.processing')}
              </p>
            )}
            <form onSubmit={send} className="flex items-end gap-2">
              <textarea
                rows={2}
                className="input-field min-h-[52px] flex-1 resize-y bg-[#F7F5F2] py-3 dark:bg-muted"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    send(e);
                  }
                }}
                placeholder={t('rarevetAi.askPlaceholder')}
                disabled={sending}
              />
              <label className="icon-btn mb-1 cursor-pointer" title={t('rarevetAi.attachFile')}>
                <Paperclip size={18} className={GOLD} />
                <input
                  type="file"
                  accept="image/*,.txt,.csv,.json,text/plain"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    const next = Array.from(e.target.files || []);
                    setFiles((prev) => [...prev, ...next].slice(0, 4));
                    e.target.value = '';
                  }}
                />
              </label>
              <button type="submit" className={`${BROWN_BTN} mb-1 h-11 w-11 px-0`} disabled={sending || (!draft.trim() && !files.length)} aria-label={isAr ? 'إرسال' : 'Send'}>
                {sending ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
              </button>
            </form>
          </div>
        </section>
      </div>
    </div>
  );
}
