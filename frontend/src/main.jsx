import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './theme.css'
// Shared design tokens + component styles ported verbatim from public/css/styles.css,
// used by Settings and Terminal/Scanner/Strategy. Its custom-property names
// differ from theme.css's (e.g. --bg-base vs --bg) but every value that overlaps is
// identical, so loading both is safe. Its own :root token block has been
// repainted to the v2 palette (see scanrApp.css's top comment).
import './scanrApp.css'
// Design-v2 component library (buttons/inputs/cards/badges/tables/tabs/modals/etc.) —
// loaded last so these shared classes are available to every ported page/component.
import './components.css'
// Apply the saved v5 theme before the first paint (also covers auth/marketing
// pages that do not mount the app shell).
try {
  if (localStorage.getItem('scanr-theme') === 'light') {
    document.documentElement.setAttribute('data-theme', 'light')
  }
} catch { /* ignore */ }
import App from './App.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
