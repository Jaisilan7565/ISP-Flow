import React, { useState } from 'react';
import { useSelector } from 'react-redux';
import { AnimatePresence, motion } from 'framer-motion';
import { Bot, X } from 'lucide-react';
import { hasPerm } from '../../store/slices/authSlice';
import { useApi } from '../../api/hooks';
import { Assistant } from '../../features/agents/AgentsPage';

/**
 * Floating AI chat (Gemini or Claude), available on every CRM page for users who may view billing.
 * The panel stays mounted while closed so the conversation is kept when it is reopened.
 */
export const ChatWidget = () => {
  const user = useSelector((s) => s.auth.user);
  const activeTab = useSelector((s) => s.ui.activeTab);
  const [open, setOpen] = useState(false);
  const allowed = Boolean(user && user.role !== 'PLATFORM_OWNER' && hasPerm(user, 'billing.view'));
  const settings = useApi(allowed ? '/agents/settings' : null);
  if (!allowed || activeTab === 'agents') return null;
  return (
    <>
      <div className={`fixed bottom-24 right-4 z-40 w-[calc(100vw-2rem)] max-w-[420px] overflow-hidden rounded-card bg-card shadow-card ring-1 ring-line sm:right-6 ${open ? '' : 'hidden'}`} style={{ height: 'min(620px, calc(100dvh - 8rem))' }}>
        <Assistant compact configured={settings.data?.assistant_configured} />
      </div>
      <motion.button
        type="button"
        whileTap={{ scale: 0.94 }}
        onClick={() => setOpen((o) => !o)}
        aria-label={open ? 'Close AI assistant' : 'Open AI assistant'}
        className="btn-primary fixed bottom-6 right-4 z-40 grid h-14 w-14 place-items-center rounded-full text-white shadow-hero sm:right-6"
      >
        <AnimatePresence mode="wait" initial={false}>
          <motion.span key={open ? 'x' : 'bot'} initial={{ rotate: -45, opacity: 0 }} animate={{ rotate: 0, opacity: 1 }} exit={{ rotate: 45, opacity: 0 }}>
            {open ? <X className="h-6 w-6" /> : <Bot className="h-6 w-6" />}
          </motion.span>
        </AnimatePresence>
      </motion.button>
    </>
  );
};

export default ChatWidget;
