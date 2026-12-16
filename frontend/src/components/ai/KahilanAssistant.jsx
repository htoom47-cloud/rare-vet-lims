import { useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import { Loader2, Send, X } from 'lucide-react';
import { rarevetAiAPI } from '../../services/api';
import { useAuth } from '../../context/AuthContext';

export default function KahilanAssistant() {
  const { pathname } = useLocation();
  const { t, i18n } = useTranslation();
  const { user, hasPermission } = useAuth();
  const enabled = !!user?.features?.rarevetAiPro && hasPermission('ai.pro.use');
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState('');
  const [conversationId, setConversationId] = useState('');
  const [sending, setSending] = useState(false);

  if (!enabled || pathname.startsWith('/ai-pro')) return null;

  const language = i18n.language?.startsWith('ar') ? 'ar' : 'en';

  const send = async (event) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    setDraft('');
    setMessages((prev) => [...prev, { id: `local-${Date.now()}`, role: 'user', content: text }]);
    try {
      let id = conversationId;
      if (!id) {
        const { data } = await rarevetAiAPI.createConversation({
          language,
          title: text.slice(0, 80),
        });
        id = data.data.id;
        setConversationId(id);
      }
      const { data } = await rarevetAiAPI.sendMessage(id, { message: text, language });
      setMessages((prev) => [...prev, data.data]);
    } catch (err) {
      toast.error(err.response?.data?.error?.message || t('rarevetAi.chatFailed'));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="fixed bottom-5 end-5 z-50 flex flex-col items-end gap-3">
      {open && (
        <section
          dir={language === 'ar' ? 'rtl' : 'ltr'}
          className="flex h-[28rem] w-[min(100vw-2.5rem,22rem)] flex-col overflow-hidden rounded-2xl border border-[#E7E0D6] bg-white shadow-xl dark:border-border dark:bg-card"
        >
          <header className="flex items-center gap-2 border-b border-[#E7E0D6] px-3 py-2 dark:border-border">
            <img src="/kahilan-badge.png" alt="" className="h-10 w-auto" />
            <p className="min-w-0 flex-1 truncate text-sm font-semibold">{t('rarevetAi.floatTitle')}</p>
            <button type="button" className="icon-btn" onClick={() => setOpen(false)} aria-label={t('rarevetAi.floatClose')}>
              <X size={16} />
            </button>
          </header>
          <div className="flex-1 space-y-2 overflow-y-auto p-3">
            {messages.map((row) => (
              <div
                key={row.id}
                className={`whitespace-pre-wrap rounded-xl px-3 py-2 text-sm ${
                  row.role === 'user'
                    ? 'bg-[#5B3A29] text-[#F7F5F2]'
                    : 'bg-[#F7F5F2] text-foreground dark:bg-muted'
                }`}
              >
                {row.content}
              </div>
            ))}
            {sending && (
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 size={12} className="animate-spin" />
                {t('rarevetAi.processing')}
              </p>
            )}
          </div>
          <form onSubmit={send} className="flex items-center gap-2 border-t border-[#E7E0D6] p-2 dark:border-border">
            <input
              className="input-field h-10 flex-1"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder={t('rarevetAi.floatPlaceholder')}
              disabled={sending}
            />
            <button
              type="submit"
              className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[#5B3A29] text-[#F7F5F2] disabled:opacity-50"
              disabled={sending || !draft.trim()}
              aria-label={language === 'ar' ? 'إرسال' : 'Send'}
            >
              {sending ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
            </button>
          </form>
        </section>
      )}
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="h-16 w-16 overflow-hidden rounded-full border-2 border-[#C9A86A] bg-[#5B3A29] shadow-lg"
        aria-label={t('rarevetAi.floatTitle')}
      >
        <img src="/kahilan-badge.png" alt="" className="h-16 max-w-none" />
      </button>
    </div>
  );
}
