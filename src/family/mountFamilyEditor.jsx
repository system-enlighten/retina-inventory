import React from 'react';
import { createRoot } from 'react-dom/client';
import RetinaFamilyEditor from './RetinaFamilyEditor.jsx';

let familyRoot = null;
let mountedEl = null;

export function mountRetinaFamilyEditor(container, props) {
  if (!container) return;
  if (mountedEl !== container) {
    unmountRetinaFamilyEditor();
    mountedEl = container;
    familyRoot = createRoot(container);
  }
  familyRoot.render(<RetinaFamilyEditor {...props} />);
}

export function unmountRetinaFamilyEditor() {
  if (familyRoot) {
    try {
      familyRoot.unmount();
    } catch {
      // ignore unmount errors
    }
    familyRoot = null;
    mountedEl = null;
  }
}

window.mountRetinaFamilyEditor = mountRetinaFamilyEditor;
window.unmountRetinaFamilyEditor = unmountRetinaFamilyEditor;
