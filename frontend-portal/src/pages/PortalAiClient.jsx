import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import { Sparkles, Send, Plus } from 'lucide-react';
import PortalLayout from '../components/portal/PortalLayout';
import { usePortal } from '../context/PortalContext';
import { portalAiAPI } from '../services/portalApi';
import { Button } from '../components/ui/button';

export default function PortalAiClient() {
  const { t, i18n } = useTranslation();
  const { customer } = usePortal();
  const [searchParams] = useSearchParams();
  const reportId = searchParams.get('report') || '';
  const enabled = !!customer?.features?.rarevetAiClient;

  const [conversations, setConversations] = useState([]);
  const [activeId, setActiveId] = useState('');
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [explainText, setExplainText] = useState('');
  const [explaining, setExplaining] = useState(false);

  const loadList = useCallback(async () => {
    if (!enabled) return;
    try {
      const { data } = await portalAiAPI.conversations();
      setConversations(data.data || []);
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('portal.ai.loadFailed'));
    }
  }, [enabled, t]);

  useEffect(() => { loadList(); }, [loadList]);

  useEffect(() => {
    if (!enabled || !reportId) return;
    let cancelled = false;
    (async () => {
      setExplaining(true);
      try {
        const { data } = await portalAiAPI.explainReport(reportId, {
          language: i18n.language?.startsWith('ar') ? 'ar' : 'en',
        });
        if (!cancelled) setExplainText(data.data?.content || '');
      } catch (err) {
        if (!cancelled) {
          toast.error(err.response?.data?.error?.message || t('portal.ai.explainFailed'));
        }
      } finally {
        if (!cancelled) setExplaining(false);
      }
    })();
    return () => { cancelled = true; };
  }, [enabled, reportId, i18n.language, t]);

  const openConversation = async (id) => {
    setActiveId(id);
    try {
      const { data } = await portalAiAPI.getConversation(id);
      setMessages(data.data?.messages || []);
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('portal.ai.loadFailed'));
    }
  };

  const newChat = async () => {
    try {
      const { data } = await portalAiAPI.createConversation({
        report_id: reportId || null,
        language: i18n.language?.startsWith('ar') ? 'ar' : 'en',
      });
      await loadList();
      await openConversation(data.data.id);
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('portal.ai.loadFailed'));
    }
  };

  const send = async (e) => {
    e.preventDefault();
    if (!activeId || !input.trim() || sending) return;
    const text = input.trim();
    setInput('');
    setMessages((prev) => [...prev, { role: 'user', content: text }]);
    setSending(true);
    try {
      const { data } = await portalAiAPI.sendMessage(activeId, {
        message: text,
        language: i18n.language?.startsWith('ar') ? 'ar' : 'en',
      });
      setMessages((prev) => [...prev, data.data]);
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('portal.ai.chatFailed'));
    } finally {
      setSending(false);
    }
  };

  if (!enabled) {
    return (
      <PortalLayout title={t('portal.ai.title')}>
        <p className="text-sm text-primary-600 dark:text-primary-300">{t('portal.ai.disabled')}</p>
      </PortalLayout>
    );
  }

  return (
    <PortalLayout title={t('portal.ai.title')} subtitle={t('portal.ai.subtitle')}>
      <div className="space-y-4">
        {reportId && (
          <div className="rounded-2xl border border-primary-200 dark:border-primary-800 bg-white/80 dark:bg-primary-950/40 p-4">
            <h2 className="font-semibold flex items-center gap-2 mb-2">
              <Sparkles size={16} /> {t('portal.ai.explainTitle')}
            </h2>
            {explaining ? (
              <p className="text-sm text-gray-500">{t('common.loading')}</p>
            ) : (
              <p className="text-sm whitespace-pre-wrap">{explainText || t('portal.ai.explainEmpty')}</p>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-[220px_1fr] gap-3 min-h-[420px]">
          <aside className="rounded-2xl border border-primary-200 dark:border-primary-800 p-3 space-y-2">
            <Button type="button" size="sm" className="w-full gap-1" onClick={newChat}>
              <Plus size={14} /> {t('portal.ai.newChat')}
            </Button>
            <ul className="space-y-1 max-h-[360px] overflow-y-auto text-sm">
              {conversations.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => openConversation(c.id)}
                    className={`w-full text-start px-2 py-1.5 rounded-lg ${
                      activeId === c.id ? 'bg-primary-600 text-white' : 'hover:bg-primary-100 dark:hover:bg-primary-800/60'
                    }`}
                  >
                    {c.title || t('portal.ai.title')}
                  </button>
                </li>
              ))}
            </ul>
          </aside>

          <section className="rounded-2xl border border-primary-200 dark:border-primary-800 flex flex-col">
            <div className="flex-1 overflow-y-auto p-4 space-y-3 text-sm">
              {!activeId && (
                <p className="text-gray-500 flex items-center gap-2">
                  <Sparkles size={16} /> {t('portal.ai.chatHint')}
                </p>
              )}
              {messages.map((m, idx) => (
                <div
                  key={m.id || idx}
                  className={`rounded-xl px-3 py-2 whitespace-pre-wrap ${
                    m.role === 'user'
                      ? 'bg-primary-600 text-white ms-8'
                      : 'bg-primary-50 dark:bg-primary-900/40 me-8'
                  }`}
                >
                  {m.content}
                </div>
              ))}
            </div>
            <form onSubmit={send} className="border-t border-primary-200 dark:border-primary-800 p-3 flex gap-2">
              <input
                className="flex-1 rounded-xl border border-primary-200 dark:border-primary-700 bg-transparent px-3 py-2 text-sm"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={t('portal.ai.messagePlaceholder')}
                disabled={!activeId || sending}
              />
              <Button type="submit" size="sm" disabled={!activeId || sending || !input.trim()} className="gap-1">
                <Send size={14} /> {t('portal.ai.send')}
              </Button>
            </form>
          </section>
        </div>
      </div>
    </PortalLayout>
  );
}
