import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { I18nProvider } from '../../../i18n/index.js';
import DataWorkbenchPage from '../DataWorkbenchPage.jsx';

const state = vi.hoisted(() => ({ accounts: [], auth: { user: { id: 'owner' } }, pool: { pools: [] } }));
vi.mock('../../../stores', () => ({
  useAuthStore: select => select(state.auth),
  usePoolStore: select => select(state.pool),
}));
vi.mock('../../../hooks', () => ({
  useCloudSync: () => ({}),
  usePersonalGameAccounts: () => state.accounts,
}));
vi.mock('../../../hooks/app/useSnapshotVersion.js', () => ({ useSnapshotVersion: () => null }));
vi.mock('../../../utils/characterUtils.js', () => ({ characterCache: { load: async () => {}, getAll: () => [] } }));
vi.mock('../workbenchCatalog.js', () => ({ isWorkbenchCatalogPool: () => true, loadWorkbenchCatalog: async () => [{ id: 'pool' }] }));
vi.mock('../WorkbenchAccountEditor.jsx', () => ({
  default: ({ startRequest, autoPromptEnabled }) => autoPromptEnabled && <p>{startRequest}</p>,
}));

it('continues screenshot import when an existing game account finishes loading', async () => {
  const originalModal = HTMLDialogElement.prototype.showModal;
  const originalClose = HTMLDialogElement.prototype.close;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  try {
    const wrap = () => <MemoryRouter><I18nProvider><DataWorkbenchPage /></I18nProvider></MemoryRouter>;
    const { rerender } = render(wrap());
    fireEvent.click(screen.getByRole('button', { name: /选择导入方式|Choose import method/ }));
    fireEvent.click(await screen.findByRole('button', { name: /小黑盒截图导入|Import a Xiaoheihe screenshot/ }));
    expect(screen.getByRole('dialog', { name: '添加游戏账号' })).toBeInTheDocument();
    state.accounts = [{ gameUid: '123', serverScope: '1' }];
    rerender(wrap());
    expect(await screen.findByText('screenshot')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: '添加游戏账号' })).not.toBeInTheDocument();
  } finally {
    cleanup();
    state.accounts = [];
    HTMLDialogElement.prototype.showModal = originalModal;
    HTMLDialogElement.prototype.close = originalClose;
  }
});
