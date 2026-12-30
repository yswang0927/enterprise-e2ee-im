import React from 'react';
import { createRoot } from 'react-dom/client';
import { BlueprintProvider } from '@blueprintjs/core';
import '@blueprintjs/core/lib/css/blueprint.css';
import '@blueprintjs/icons/lib/css/blueprint-icons.css';
import './admin.css';
import AdminApp from './AdminApp.jsx';
import { L10nProvider } from '../l10n';

createRoot(document.getElementById('admin-root')).render(
  <BlueprintProvider>
    <L10nProvider>
      <AdminApp />
    </L10nProvider>
  </BlueprintProvider>
);
