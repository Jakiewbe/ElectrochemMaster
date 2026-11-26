import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { applyInitialDocumentTheme } from './theme';
import './index.css';
import App from './App';

applyInitialDocumentTheme();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
