import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import { Sparkles, Send, Plus } from 'lucide-react';
import { rarevetAiAPI } from '../services/api';
import { useAuth } from '../context/AuthContext';
import PageHeader from '../components/ui/PageHeader';

export default function AiPro() {
  const { t, i18n } = useTranslation();
  const { hasPermission, user } = useAuth();
  const enabled = !!user?.features?.rarevetAiPro && hasPermission('ai.pro.use');
  const [conversations, setConversations] = useState([]);
  const [activeId, setActiveId] = useState('');
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);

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

  const openConversation = async (id) => {
    setActiveId(id);
    setLoading(true);
    try {
      const { data } = await rarevetAiAPI.getConversation(id);
      setMessages(data.data?.messages || []);
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('rarevetAi.loadFailed'));
    } finally {
      setLoading(false);
    }
  };

  const newChat = async () => {
    try {
      const { data } = await rarevetAiAPI.createConversation({
        language: i18n.language?.startsWith('ar') ? 'ar' : 'en',
      });
      await loadList();
      setActiveId(data.data.id);
      setMessages([]);
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('rarevetAi.loadFailed'));
    }
  };

  const send = async (e) => {
    e.preventDefault();
    if (!activeId || !input.trim()) return;
    setSending(true);
    const text = input.trim();
    setInput('');
    setMessages((prev) => [...prev, { id: `u-${Date.now()}`, role: 'user', content: text }]);
    try {
      const { data } = await rarevetAiAPI.sendMessage(activeId, {
        message: text,
        language: i18n.language?.startsWith('ar') ? 'ar' : 'en',
      });
      setMessages((prev) => [...prev, data.data]);
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('rarevetAi.chatFailed'));
    } finally {
      setSending(false);
    }
  };

  if (!enabled) {
    return (
      <div className="card p-8 text-center text-gray-500">
        {t('rarevetAi.proDisabled')}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <PageHeader title={t('nav.rarevetAiPro')} subtitle={t('rarevetAi.proSubtitle')} />
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 min-h-[60vh]">
        <div className="card p-3 space-y-2">
          <button type="button" className="btn-primary w-full text-sm flex items-center justify-center gap-1" onClick={newChat}>
            <Plus size={14} /> {t('rarevetAi.newChat')}
          </button>
          <div className="space-y-1 max-h-[55vh] overflow-y-auto">
            {conversations.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => openConversation(c.id)}
                className={`w-full text-start text-sm p-2 rounded-lg border ${activeId === c.id ? 'bg-primary-50 border-primary-300' : 'hover:bg-gray-50 dark:hover:bg-gray-800'}`}
              >
                {c.title || t('nav.rarevetAiPro')}
              </button>
            ))}
          </div>
        </div>
        <div className="md:col-span-2 card p-4 flex flex-col">
          <div className="flex-1 overflow-y-auto space-y-3 mb-3 min-h-[40vh]">
            {loading && <p className="text-gray-500 text-sm">{t('common.loading')}</p>}
            {!loading && !messages.length && (
              <p className="text-gray-500 text-sm flex items-center gap-2">
                <Sparkles size={16} /> {t('rarevetAi.chatHint')}
              </p>
            )}
            {messages.map((m) => (
              <div
                key={m.id}
                className={`rounded-lg p-3 text-sm whitespace-pre-wrap ${
                  m.role === 'user'
                    ? 'bg-primary-600 text-white ms-8'
                    : 'bg-gray-100 dark:bg-gray-800 me-8'
                }`}
              >
                {m.content}
              </div>
            ))}
          </div>
          <form onSubmit={send} className="flex gap-2">
            <input
              className="input-field flex-1"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={t('rarevetAi.messagePlaceholder')}
              disabled={!activeId || sending}
            />
            <button type="submit" className="btn-primary" disabled={!activeId || sending || !input.trim()}>
              <Send size={16} />
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
