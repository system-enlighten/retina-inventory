import React from 'react';
import { createRoot } from 'react-dom/client';
import AccountsRoot from './AccountsRoot.jsx';

let root = null;
let mountedContainer = null;

export function mountRetinaAccounts(container, props) {
  if (!container) return;
  if (mountedContainer !== container) {
    unmountRetinaAccounts();
    mountedContainer = container;
    root = createRoot(container);
  }
  root.render(<AccountsRoot {...props} />);
}

export function unmountRetinaAccounts() {
  if (root) {
    try {
      root.unmount();
    } catch {
      // ignore unmount error
    }
    root = null;
    mountedContainer = null;
  }
}

window.mountRetinaAccounts = mountRetinaAccounts;
window.unmountRetinaAccounts = unmountRetinaAccounts;
window.dispatchEvent(new Event('retina-accounts-ready'));
