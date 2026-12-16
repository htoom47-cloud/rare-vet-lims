import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import { Loader2, LocateFixed, Maximize2, Minimize2, Send, Shrink, X } from 'lucide-react';
import { rarevetAiAPI } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../context/ThemeContext';
import KahilanRichAnswer from './KahilanRichAnswer';

const STORAGE_KEY = 'kahilan-float-position';
const DRAG_THRESHOLD = 6;
const MARGIN = 8;
const BADGE_RATIO = 422 / 1024;

const readPosition = () => {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (typeof parsed?.x === 'number' && typeof parsed?.y === 'number') return parsed;
  } catch {
    /* ignore a damaged saved position */
  }
  return null;
};

const iconGuess = () => {
  const width = window.innerWidth < 640 ? 140 : 180;
  return { width, height: Math.round(width * BADGE_RATIO) };
};

const defaultPosition = (width, height, rtl) => {
  const margin = 20;
  return {
    x: rtl ? margin : Math.max(margin, window.innerWidth - width - margin),
    y: Math.max(margin, window.innerHeight - height - margin),
  };
};

const clamp = (pos, width, height) => {
  const maxX = Math.max(MARGIN, window.innerWidth - width - MARGIN);
  const maxY = Math.max(MARGIN, window.innerHeight - height - MARGIN);
  return {
    x: Math.min(Math.max(pos.x, MARGIN), maxX),
    y: Math.min(Math.max(pos.y, MARGIN), maxY),
  };
};

const placePanel = (icon, panelW, panelH) => {
  const gap = 12;
  let top = icon.y - panelH - gap;
  if (top < MARGIN) top = icon.y + icon.height + gap;
  if (top + panelH > window.innerHeight - MARGIN) {
    top = Math.max(MARGIN, window.innerHeight - panelH - MARGIN);
  }
  let left = icon.x;
  if (left + panelW > window.innerWidth - MARGIN) left = window.innerWidth - panelW - MARGIN;
  if (left < MARGIN) left = MARGIN;
  return { left, top };
};

export default function KahilanAssistant() {
  const { pathname } = useLocation();
  const { t, i18n } = useTranslation();
  const { user, hasPermission } = useAuth();
  const { language: themeLanguage } = useTheme();
  const enabled = !!user?.features?.rarevetAiPro && hasPermission('ai.pro.use');
  const visible = enabled && !pathname.startsWith('/ai-pro');
  const [panelMode, setPanelMode] = useState('closed');
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState('');
  const [conversationId, setConversationId] = useState('');
  const [sending, setSending] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [pos, setPos] = useState(() => {
    const guess = iconGuess();
    const rtl = (localStorage.getItem('language') || 'en') === 'ar';
    const saved = readPosition();
    return clamp(saved || defaultPosition(guess.width, guess.height, rtl), guess.width, guess.height);
  });
  const [panelBox, setPanelBox] = useState(null);
  const iconRef = useRef(null);
  const dragRef = useRef(null);
  const placedRef = useRef(Boolean(readPosition()));
  const suppressClick = useRef(false);
  const rtl = themeLanguage === 'ar';
  const hasStatement = messages.some((row) => row.structured_json?.statement);

  const measureIcon = () => {
    const rect = iconRef.current?.getBoundingClientRect();
    if (rect?.width && rect?.height) return { width: rect.width, height: rect.height };
    return iconGuess();
  };

  useEffect(() => {
    if (!visible || placedRef.current) return;
    const size = measureIcon();
    setPos(defaultPosition(size.width, size.height, rtl));
  }, [visible, rtl]);

  useEffect(() => {
    const onResize = () => {
      const size = measureIcon();
      setPos((current) => (
        placedRef.current
          ? clamp(current, size.width, size.height)
          : defaultPosition(size.width, size.height, document.documentElement.dir === 'rtl')
      ));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useLayoutEffect(() => {
    if (!visible || panelMode === 'closed') {
      setPanelBox(null);
      return;
    }
    const icon = measureIcon();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (panelMode === 'max') {
      setPanelBox({ left: MARGIN, top: MARGIN, width: vw - MARGIN * 2, height: vh - MARGIN * 2 });
      return;
    }
    const width = Math.min(hasStatement ? 640 : 352, vw - MARGIN * 2);
    const height = panelMode === 'min' ? 56 : Math.min(448, vh - MARGIN * 2);
    const placed = placePanel({ x: pos.x, y: pos.y, width: icon.width, height: icon.height }, width, height);
    setPanelBox({ ...placed, width, height });
  }, [visible, panelMode, pos.x, pos.y, hasStatement]);

  const language = i18n.language?.startsWith('ar') ? 'ar' : 'en';

  const sendText = async (text) => {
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

  const send = (event) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text) return undefined;
    setDraft('');
    return sendText(text);
  };

  const resetPosition = () => {
    placedRef.current = false;
    localStorage.removeItem(STORAGE_KEY);
    const size = measureIcon();
    setPos(defaultPosition(size.width, size.height, rtl));
  };

  const onPointerDown = (event) => {
    if (event.button != null && event.button !== 0) return;
    suppressClick.current = false;
    const size = measureIcon();
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: pos.x,
      originY: pos.y,
      width: size.width,
      height: size.height,
      moved: false,
    };
    setDragging(true);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* pointer capture is optional */
    }
  };

  const onPointerMove = (event) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    drag.moved = true;
    setPos(clamp({ x: drag.originX + dx, y: drag.originY + dy }, drag.width, drag.height));
  };

  const finishDrag = (event) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    if (drag.moved) {
      suppressClick.current = true;
      placedRef.current = true;
      setPos((current) => {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
        return current;
      });
    }
  };

  const onIconClick = () => {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    setPanelMode((mode) => (mode === 'closed' || mode === 'min' ? 'normal' : 'closed'));
  };

  if (!visible) return null;

  return (
    <>
      {panelBox && (
        <section
          dir={language === 'ar' ? 'rtl' : 'ltr'}
          className="fixed z-[70] flex flex-col overflow-hidden rounded-2xl border border-[#E7E0D6] bg-white shadow-xl dark:border-border dark:bg-card"
          style={{ left: panelBox.left, top: panelBox.top, width: panelBox.width, height: panelBox.height }}
        >
          <header className="flex h-14 shrink-0 items-center gap-2 border-b border-[#E7E0D6] px-3 dark:border-border">
            <img src="/kahilan-badge.png" alt="" className="h-8 w-auto" />
            <p className="min-w-0 flex-1 truncate text-sm font-semibold">{t('rarevetAi.floatTitle')}</p>
            <button type="button" className="icon-btn" onClick={resetPosition} aria-label={t('rarevetAi.floatReset')} title={t('rarevetAi.floatReset')}>
              <LocateFixed size={16} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setPanelMode((mode) => (mode === 'max' ? 'normal' : mode === 'normal' ? 'min' : 'normal'))}
              aria-label={t('rarevetAi.floatMinimize')}
              title={t('rarevetAi.floatMinimize')}
            >
              <Minimize2 size={16} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setPanelMode((mode) => (mode === 'max' ? 'normal' : 'max'))}
              aria-label={panelMode === 'max' ? t('rarevetAi.floatRestore') : t('rarevetAi.floatMaximize')}
              title={panelMode === 'max' ? t('rarevetAi.floatRestore') : t('rarevetAi.floatMaximize')}
            >
              {panelMode === 'max' ? <Shrink size={16} /> : <Maximize2 size={16} />}
            </button>
            <button type="button" className="icon-btn" onClick={() => setPanelMode('closed')} aria-label={t('rarevetAi.floatClose')}>
              <X size={16} />
            </button>
          </header>
          {panelMode !== 'min' && (
            <>
              <div className="flex-1 space-y-2 overflow-y-auto p-3">
                {messages.map((row) => (
                  <div
                    key={row.id}
                    className={`rounded-xl px-3 py-2 text-sm ${
                      row.role === 'user'
                        ? 'whitespace-pre-wrap bg-[#5B3A29] text-[#F7F5F2]'
                        : 'bg-[#F7F5F2] text-foreground dark:bg-muted'
                    }`}
                  >
                    <p className="whitespace-pre-wrap">{row.content}</p>
                    {row.role === 'assistant' && (
                      <KahilanRichAnswer data={row.structured_json} onChoose={sendText} />
                    )}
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
            </>
          )}
        </section>
      )}
      <button
        ref={iconRef}
        type="button"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        onClick={onIconClick}
        onDragStart={(event) => event.preventDefault()}
        className={`fixed z-[60] border-0 bg-transparent p-0 ${dragging ? 'cursor-grabbing' : 'cursor-grab'}`}
        style={{ left: pos.x, top: pos.y, touchAction: 'none' }}
        aria-label={t('rarevetAi.floatTitle')}
      >
        <img
          src="/kahilan-badge.png"
          alt=""
          draggable={false}
          onLoad={() => {
            const size = measureIcon();
            setPos((current) => clamp(
              placedRef.current ? current : defaultPosition(size.width, size.height, rtl),
              size.width,
              size.height
            ));
          }}
          className="pointer-events-none block h-auto w-[140px] select-none sm:w-[180px]"
          style={{ filter: 'drop-shadow(0 6px 14px rgba(91, 58, 41, 0.22))', WebkitTouchCallout: 'none' }}
        />
      </button>
    </>
  );
}
