import React from 'react';
import ReactDOM from 'react-dom/client';
import './styles/tokens.css';
import './styles/buttons.css';
import './styles/global.css';
import { App } from './App';

// Automatically send same-origin session cookie and notify App on mid-session 401 expiry
const origFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  let pathname = rawUrl;
  try {
    pathname = new URL(rawUrl, window.location.origin).pathname;
  } catch {
    // keep rawUrl fallback
  }
  const isApi = pathname.startsWith('/api/') && pathname !== '/api/health';
  if (!isApi) return origFetch(input, init);
  const res = await origFetch(input, {
    ...init,
    credentials: init?.credentials ?? 'same-origin',
  });
  if (!pathname.startsWith('/api/auth/') && res.status === 401) {
    window.dispatchEvent(new Event('qqbot:unauthorized'));
  }
  return res;
};

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
