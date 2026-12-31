import React from 'react';
import { createRoot } from 'react-dom/client';
import { BlueprintProvider } from '@blueprintjs/core';
import '@blueprintjs/core/lib/css/blueprint.css';
import '@blueprintjs/icons/lib/css/blueprint-icons.css';
import "@blueprintjs/select/lib/css/blueprint-select.css";
import './styles.css';
import './client/theme.js';
import App from './App.jsx';
import { L10nProvider } from './l10n';

createRoot(document.getElementById('root')).render(
  <BlueprintProvider>
    <L10nProvider>
      <App />
    </L10nProvider>
  </BlueprintProvider>
);
