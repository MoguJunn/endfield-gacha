import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import GachaModals from '../GachaModals.jsx';

vi.mock('../../../AuthModal', () => ({ default: () => null }));
vi.mock('../../../hooks/app/usePersonalGameAccounts.js', () => ({ usePersonalGameAccounts: () => [{ gameUid: 'same', serverId: '1' }] }));
vi.mock('../../../i18n/index.js', async importOriginal => ({ ...await importOriginal(), useI18n: () => ({ t: key => key, locale: 'zh-CN', isEnglish: false,
  formatNumber: String, formatDateTime: String }) }));

const base = { pools: [], history: [], accounts: [{ gameUid: 'same', nickName: '测试' }] };
function preview(data, confirmImport) {
  return render(<GachaModals knownDrawers={[]} toasts={[]} confirmState={{ isOpen: false }}
    pendingImport={{ data }} confirmImport={confirmImport} setPendingImport={vi.fn()} />);
}

describe('file import server confirmation', () => {
  it('keeps both server scopes and avoids overriding the entire backup with one verified account', async () => {
    const confirmImport = vi.fn();
    preview({ ...base, accounts: [{ ...base.accounts[0], serverId: '1' }, { ...base.accounts[0], serverId: 'bilibili' }] }, confirmImport);
    const button = screen.getByRole('button', { name: 'modals.import.confirm' });
    await waitFor(() => expect(button).toBeEnabled());
    expect(screen.getByText('官服')).toBeInTheDocument();
    expect(screen.getByText('B服')).toBeInTheDocument();
    expect(screen.getByRole('note', { name: '导入区服提醒' })).toHaveTextContent('旧记录不会因此被删除');
    fireEvent.click(button);
    expect(confirmImport).toHaveBeenCalledWith({ accountOverride: null });
  });

  it.each([['1', '官服'], ['bilibili', 'B服'], ['2', '亚服'], ['3', '欧/美服']])(
    'requires a server for a manually confirmed Excel and sends %s', async (serverId, serverLabel) => {
      const confirmImport = vi.fn();
      preview({ ...base, sourceFormatId: 'endfield_helper_summary_xlsx', accountServerMissing: true,
        history: [{ gameUid: 'same', nickName: '测试', rarity: 4, timestamp: '2026-09-02T03:42:29.322Z' }] }, confirmImport);
      const select = screen.getByRole('combobox', { name: 'Excel 游戏区服' });
      await waitFor(() => expect(select).toHaveValue(''));
      const button = screen.getByRole('button', { name: 'modals.import.confirm' });
      expect(button).toBeDisabled();
      fireEvent.change(select, { target: { value: serverId } });
      await waitFor(() => expect(button).toBeEnabled());
      expect(screen.getByText(/本次导入区服：/)).toHaveTextContent(serverLabel);
      expect(screen.getByText(/备份有 1 条记录缺少对象名称/)).toBeInTheDocument();
      fireEvent.click(button);
      expect(confirmImport).toHaveBeenCalledWith({ accountOverride: { gameUid: 'same', nickName: '测试', serverId } });
    }
  );
});
