import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { applyThemeChoice, loadThemeChoice } from './theme';
import './styles.css';

const container = document.getElementById('root');
if (!container) {
  throw new Error('Root element #root is missing from index.html');
}

// Apply the saved theme before the first paint (no flash of the other theme).
applyThemeChoice(loadThemeChoice());

createRoot(container).render(
  <StrictMode>
    <App api={window.hyperdrive} />
  </StrictMode>
);
