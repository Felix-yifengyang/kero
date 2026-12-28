import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { MailboxView } from './views/MailboxView.tsx';
import { PetView } from './views/PetView.tsx';
import './index.css';

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root');

const view = new URLSearchParams(window.location.search).get('view');

createRoot(root).render(
  <StrictMode>
    {view === 'chat' ? <MailboxView /> : <PetView />}
  </StrictMode>,
);
