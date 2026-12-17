// STI-hub — Painel do Chatwoot (Dashboard App). Casca pública: os dados vêm de /api/chatwoot/*,
// que exige a sessão MFA do vendedor. A origem do Chatwoot (pública) confere o postMessage.
import React from 'react';
import { chatwootDashboardOrigin } from '../../modules/chatwoot/config';
import ChatwootPanel from '../components/ChatwootPanel';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'STI-hub | Chatwoot' };

export default function ChatwootPage() {
  return <ChatwootPanel chatwootOrigin={chatwootDashboardOrigin()} />;
}
