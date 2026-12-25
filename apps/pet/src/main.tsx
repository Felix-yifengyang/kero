import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ChatView } from './views/ChatView.tsx';
import { PetView } from './views/PetView.tsx';
import './index.css';

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root');

const view = new URLSearchParams(window.location.search).get('view');

createRoot(root).render(
  <StrictMode>
    {view === 'chat' ? <ChatView /> : <PetView />}
  </StrictMode>,
);
