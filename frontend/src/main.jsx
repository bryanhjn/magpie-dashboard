import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.jsx';
import './styles.css';

async function loadWatchConfig() {
  await new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = '/config.js?v=' + Date.now();
    script.onload = resolve;
    script.onerror = resolve;
    document.head.appendChild(script);
  });
}

await loadWatchConfig();

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
