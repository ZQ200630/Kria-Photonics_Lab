import React from 'react';
import { createRoot } from 'react-dom/client';
import UpdatePanel from '../../src/components/UpdatePanel';
let installed = false;
(window as any).__TAURI_INTERNALS__ = { invoke: async (command: string) => {
  if (command === 'desktop_current_version') return '1.0.3';
  if (command === 'desktop_check_update') return {id: 1, version: '1.0.5', notes: null, source: 'online', verified: false};
  if (command === 'desktop_install_update') { installed = true; return; }
  throw new Error('Unexpected command ' + command);
}};
window.confirm = () => false;
createRoot(document.getElementById('root')!).render(<UpdatePanel boardConnected={false} captureMayBeRunning={false}/>);
setTimeout(() => {
  [...document.querySelectorAll('button')].find(b => b.textContent === 'Check for Updates')?.click();
  setTimeout(() => {
    [...document.querySelectorAll('button')].find(b => b.textContent === 'Install Update')?.click();
    setTimeout(() => { document.getElementById('result')!.textContent = installed ? 'PASS installed without WebKit confirm' : 'FAIL install did not start'; }, 300);
  }, 300);
}, 300);
