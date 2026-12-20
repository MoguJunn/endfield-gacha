import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../../i18n/index.js';
import DataWorkbenchPage from '../DataWorkbenchPage.jsx';

const state = vi.hoisted(() => ({ accounts: [], auth: { user: { id: 'owner' }, authResolved: true }, pool: { pools: [] },
  personal: { ownerId: 'owner', phase: 'loading', hasSnapshot: false }, retry: vi.fn() }));
vi.mock('../../../stores', () => ({
  useAuthStore: select => select(state.auth),
  usePoolStore: select => select(state.pool),
  usePersonalDataStore: select => select(state.personal),
}));
vi.mock('../../../hooks', () => ({
  useCloudSync: () => ({ refreshPersonalData: state.retry }),
  usePersonalGameAccounts: () => state.accounts,
}));
vi.mock('../../../hooks/app/useSnapshotVersion.js', () => ({ useSnapshotVersion: () => null }));
vi.mock('../../../utils/characterUtils.js', () => ({ characterCache: { load: async () => {}, getAll: () => [] } }));
vi.mock('../workbenchCatalog.js', () => ({ isWorkbenchCatalogPool: () => true, loadWorkbenchCatalog: async () => [{ id: 'pool' }] }));
vi.mock('../WorkbenchAccountEditor.jsx', () => ({
  default: ({ accountHeader, startRequest, autoPromptEnabled }) => <>{accountHeader}{autoPromptEnabled && <p>{startRequest}</p>}</>,
}));

const originalModal = HTMLDialogElement.prototype.showModal;
const originalClose = HTMLDialogElement.prototype.close;
const wrap = (path = '/') => <MemoryRouter initialEntries={[path]}><I18nProvider><DataWorkbenchPage /></I18nProvider></MemoryRouter>;
beforeEach(() => {
  state.auth = { user: { id: 'owner' }, authResolved: true };
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  state.personal = { ownerId: 'owner', phase: 'loading', hasSnapshot: false };
  state.accounts = [];
  state.retry.mockClear();
});
afterEach(() => {
  cleanup();
  HTMLDialogElement.prototype.showModal = originalModal;
  HTMLDialogElement.prototype.close = originalClose;
});

it('waits for the restored owner before accepting a file through the chooser link', async () => {
  state.auth = { user: null, authResolved: false };
  const view = () => wrap('/data-workbench?import=choose');
  const { rerender } = render(view());
  expect(await screen.findByText(/正在确认登录状态|Checking sign-in status/)).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).toBeNull();
  state.auth = { user: { id: 'owner' }, authResolved: true };
  rerender(view());
  expect(await screen.findByRole('button', { name: /导入文件|Import a file/ })).toBeInTheDocument();
});

it('continues screenshot import without asking for a new account while loading', async () => {
  const { rerender } = render(wrap());
  fireEvent.click(screen.getByRole('button', { name: /选择导入方式|Choose import method/ }));
  fireEvent.click(await screen.findByRole('button', { name: /小黑盒截图导入|Import a Xiaoheihe screenshot/ }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  state.accounts = [{ gameUid: '123', serverScope: '1' }];
  state.personal = { ownerId: 'owner', phase: 'ready', hasSnapshot: true };
  rerender(wrap());
  expect(await screen.findByText('screenshot')).toBeInTheDocument();
});

it.each(['manual', 'screenshot'])('preserves the %s deep link across owner changes, building, errors and retry', async entry => {
  const view = () => wrap(`/m/data-workbench?import=${entry}`);
  state.personal = { ownerId: 'previous', phase: 'ready', hasSnapshot: true };
  state.accounts = [{ gameUid: 'old', serverScope: '1' }];
  const { rerender } = render(view());
  expect(screen.queryByText(/old/)).not.toBeInTheDocument();
  state.personal = { ownerId: 'owner', phase: 'building', hasSnapshot: false };
  state.accounts = [];
  rerender(view());
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  state.personal.phase = 'error';
  rerender(view());
  fireEvent.click(screen.getByRole('button', { name: /重试|Retry/ }));
  expect(state.retry).toHaveBeenCalledOnce();
  state.personal = { ownerId: 'owner', phase: 'ready', hasSnapshot: true };
  state.accounts = [{ gameUid: '123', serverScope: '1' }];
  rerender(view());
  expect(await screen.findByText(entry)).toBeInTheDocument();
  expect(screen.getByRole('option', { name: /123/ })).toBeInTheDocument();
});

it('only opens the account dialog on a verified empty response and allows cancellation', async () => {
  state.personal = { ownerId: 'owner', phase: 'empty', hasSnapshot: true };
  render(wrap('/data-workbench?import=manual'));
  expect(await screen.findByRole('dialog', { name: /添加游戏账号|Add game account/ })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /取消|Cancel/ }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});
