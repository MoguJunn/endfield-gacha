import { useState, useEffect, useCallback, useRef } from 'react';
import { useAuthStore } from '../../stores';
import { validateUserData } from '../../utils/validators';
import {
  getPrimaryAccountPasswordError,
  validateAccountPassword,
} from '../../utils/authSecurity.js';
import * as userService from '../../services/admin/userService';
import * as announcementService from '../../services/admin/announcementService';
import * as accountRecoveryService from '../../services/admin/accountRecoveryService';
import { invalidatePublicCache } from '../../services/admin/publicCacheService';
import { ACCOUNT_RECOVERY_QQ_GROUP } from '../../constants/community';

function getTemporaryPasswordValidationMessage(password) {
  const validation = validateAccountPassword(password);
  if (validation.isValid) {
    return null;
  }

  switch (getPrimaryAccountPasswordError(validation)) {
    case 'required':
    case 'too_short':
      return '临时密码至少需要 8 位字符';
    case 'too_long':
      return '临时密码长度不能超过 100 位';
    case 'too_simple':
      return '临时密码需要至少包含两类字符，例如字母和数字';
    default:
      return '临时密码不符合安全要求';
  }
}

/**
 * 管理后台数据统一管理 Hook
 * 负责：用户与公告的数据获取与 CRUD 操作
 */
export function useAdminData(showToast, activeMenu = 'automation') {
  const user = useAuthStore(state => state.user);
  const userRole = useAuthStore(state => state.userRole);

  // 数据状态
  const [directory, setDirectory] = useState({ users: [], total: 0, page: 1, limit: 100 });
  const [directoryOptions, setDirectoryOptions] = useState({ q: '', role: 'all', sort: 'created_at', direction: 'desc', page: 1 });
  const [directoryState, setDirectoryState] = useState({ loading: true, error: '' });
  const [directoryReload, setDirectoryReload] = useState(0);
  const directoryRequest = useRef({ sequence: 0 }).current;
  const [announcements, setAnnouncements] = useState([]);
  const [accountRecoveryRequests, setAccountRecoveryRequests] = useState([]);
  const [actionLoading, setActionLoading] = useState(null);
  const [sectionStates, setSectionStates] = useState({});
  const requests = useRef(new Map());
  const loadedSections = useRef(new Set());
  const section = activeMenu;
  const requiresList = ['announcements', 'accountRecovery'].includes(section);
  const sectionState = sectionStates[section];
  const showDirectory = activeMenu === 'users' || activeMenu === 'userData';

  const reloadDirectory = useCallback(async () => {
    if (!user || userRole !== 'super_admin' || !showDirectory) return;
    const ticket = ++directoryRequest.sequence;
    setDirectoryState({ loading: true, error: '' });
    try {
      const result = await userService.loadUsers(directoryOptions);
      if (directoryRequest.sequence !== ticket) return;
      if (result.page > 1 && !result.users.length) {
        setDirectoryOptions(previous => ({ ...previous, page: Math.max(1, Math.ceil(result.total / result.limit)) }));
        return;
      }
      setDirectory(result);
      setDirectoryState({ loading: false, error: '' });
    } catch (error) {
      if (directoryRequest.sequence === ticket) setDirectoryState({ loading: false, error: error.message });
    }
  }, [directoryOptions, directoryRequest, showDirectory, user, userRole]);

  useEffect(() => {
    if (!showDirectory) return undefined;
    const timer = setTimeout(reloadDirectory, 160);
    return () => { clearTimeout(timer); ++directoryRequest.sequence; };
  }, [directoryReload, directoryRequest, reloadDirectory, showDirectory]);

  const updateDirectory = useCallback((patch) => {
    ++directoryRequest.sequence;
    setDirectoryState({ loading: true, error: '' });
    setDirectoryOptions(previous => ({ ...previous, page: 1, ...patch }));
  }, [directoryRequest]);

  const ensureSuperAdmin = useCallback(() => {
    if (userRole !== 'super_admin') {
      showToast('需要超级管理员权限', 'error');
      return false;
    }
    return true;
  }, [userRole, showToast]);

  const loadAdminData = useCallback(async (force = false) => {
    if (!user || userRole !== 'super_admin' || !requiresList) return;
    if (!force && (loadedSections.current.has(section) || requests.current.has(section))) return;

    const ticket = Symbol(section);
    requests.current.set(section, ticket);
    setSectionStates(previous => ({ ...previous, [section]: { loading: true } }));
    const [load, publish] = {
      announcements: [announcementService.loadAnnouncements, setAnnouncements],
      accountRecovery: [accountRecoveryService.loadAccountRecoveryRequests, setAccountRecoveryRequests],
    }[section];

    try {
      const result = await load();
      if (requests.current.get(section) !== ticket) return;
      publish(result);
      loadedSections.current.add(section);
      setSectionStates(previous => ({ ...previous, [section]: { loading: false } }));
    } catch (error) {
      if (requests.current.get(section) !== ticket) return;
      loadedSections.current.delete(section);
      setSectionStates(previous => ({ ...previous, [section]: { loading: false, error: error.message } }));
    } finally {
      if (requests.current.get(section) === ticket) requests.current.delete(section);
    }
  }, [requiresList, section, user, userRole]);

  // 加载所有数据
  useEffect(() => {
    loadAdminData(false);
  }, [loadAdminData]);

  // ========== 用户管理函数 ==========
  const saveUser = useCallback(async (userForm, editingUser, onSuccess) => {
    if (!ensureSuperAdmin()) return;

    const isCreating = !editingUser;
    const validation = validateUserData(userForm, isCreating);

    if (!validation.isValid) {
      validation.errors.forEach(error => {
        showToast(error, 'error');
      });
      return;
    }

    if (userForm.role === 'super_admin') {
      showToast('禁止通过此接口创建超级管理员', 'error');
      return;
    }

    if (!['user', 'admin'].includes(userForm.role)) {
      showToast('无效的角色类型，只允许 user 或 admin', 'error');
      return;
    }

    setActionLoading('user');

    try {
      if (editingUser) {
        await userService.updateUserProfile(editingUser.id, userForm);
        showToast('用户已更新', 'success');
      } else {
        await userService.createUser(userForm);
        showToast('用户已创建', 'success');
      }
      setDirectoryReload(value => value + 1);

      onSuccess?.();
    } catch (error) {
      showToast('保存用户失败: ' + error.message, 'error');
    } finally {
      setActionLoading(null);
    }
  }, [ensureSuperAdmin, showToast]);

  const deleteUser = useCallback(async (user) => {
    if (!ensureSuperAdmin()) return;

    if (user.role === 'super_admin') {
      showToast('无法删除超级管理员账户', 'error');
      return;
    }

    if (!window.confirm(`确定要删除用户「${user.username}」吗？此操作将删除该用户的所有数据，且无法撤销。`)) {
      return;
    }

    setActionLoading(user.id);

    try {
      await userService.deleteUser(user.id);
      setDirectoryReload(value => value + 1);
      showToast('用户已删除', 'success');
    } catch (error) {
      showToast('删除用户失败: ' + error.message, 'error');
    } finally {
      setActionLoading(null);
    }
  }, [ensureSuperAdmin, showToast]);

  const repairProfile = useCallback(async (userId) => {
    if (!ensureSuperAdmin()) return;
    setActionLoading(userId);
    try {
      await userService.repairUserProfile(userId);
      setDirectoryReload(value => value + 1);
      showToast('已补建用户资料', 'success');
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      setActionLoading(null);
    }
  }, [ensureSuperAdmin, showToast]);

  const resetUserPassword = useCallback(async (user, temporaryPassword, onSuccess) => {
    if (!ensureSuperAdmin()) return;

    const normalizedPassword = String(temporaryPassword || '').trim();
    const passwordError = getTemporaryPasswordValidationMessage(normalizedPassword);
    if (passwordError) {
      showToast(passwordError, 'error');
      return;
    }

    setActionLoading(`reset_password_${user.id}`);

    try {
      await userService.resetUserPassword(user.id, normalizedPassword);
      showToast('临时密码已设置，请通过可信渠道告知用户', 'success');
      onSuccess?.();
    } catch (error) {
      showToast('重置密码失败: ' + error.message, 'error');
    } finally {
      setActionLoading(null);
    }
  }, [ensureSuperAdmin, showToast]);

  // ========== 公告管理函数 ==========
  const saveAnnouncement = useCallback(async (announcementForm, editingAnnouncement, onSuccess) => {
    if (!ensureSuperAdmin()) return;
    if (!announcementForm.title.trim() || !announcementForm.content.trim()) {
      showToast('标题和内容不能为空', 'error');
      return;
    }

    setActionLoading('announcement');

    try {
      if (editingAnnouncement) {
        const updatedAt = await announcementService.updateAnnouncement(editingAnnouncement.id, announcementForm);

        setAnnouncements(prev => prev.map(a =>
          a.id === editingAnnouncement.id ? { ...a, ...announcementForm, updated_at: updatedAt } : a
        ));
        await invalidatePublicCache('announcements', 'admin:announcement:update');
        showToast('公告已更新', 'success');
      } else {
        const data = await announcementService.createAnnouncement(announcementForm);
        setAnnouncements(prev => [data, ...prev]);
        await invalidatePublicCache('announcements', 'admin:announcement:create');
        showToast('公告已创建', 'success');
      }

      onSuccess?.();
    } catch (error) {
      showToast('保存公告失败: ' + error.message, 'error');
    } finally {
      setActionLoading(null);
    }
  }, [ensureSuperAdmin, showToast]);

  const toggleAnnouncementActive = useCallback(async (announcement) => {
    if (!ensureSuperAdmin()) return;
    setActionLoading(announcement.id);

    try {
      await announcementService.setAnnouncementActive(announcement.id, !announcement.is_active);
      setAnnouncements(prev => prev.map(a =>
        a.id === announcement.id ? { ...a, is_active: !a.is_active } : a
      ));
      await invalidatePublicCache('announcements', 'admin:announcement:toggle');
      showToast(announcement.is_active ? '公告已停用' : '公告已激活', 'success');
    } catch (error) {
      showToast('操作失败: ' + error.message, 'error');
    } finally {
      setActionLoading(null);
    }
  }, [ensureSuperAdmin, showToast]);

  const deleteAnnouncement = useCallback(async (announcementId) => {
    if (!ensureSuperAdmin()) return;
    if (!window.confirm('确定要删除这条公告吗？此操作无法撤销。')) return;

    setActionLoading(announcementId);

    try {
      await announcementService.deleteAnnouncement(announcementId);
      setAnnouncements(prev => prev.filter(a => a.id !== announcementId));
      await invalidatePublicCache('announcements', 'admin:announcement:delete');
      showToast('公告已删除', 'success');
    } catch (error) {
      showToast('删除失败: ' + error.message, 'error');
    } finally {
      setActionLoading(null);
    }
  }, [ensureSuperAdmin, showToast]);

  const updateAccountRecoveryRequest = useCallback(async (request, updateData) => {
    if (!ensureSuperAdmin()) return;

    setActionLoading(request.id);

    try {
      const payload = {
        ...updateData,
        handled_by: user?.id || null
      };

      await accountRecoveryService.updateAccountRecoveryRequest(request.id, payload);
      await loadAdminData(true);
      showToast('账号恢复申请已更新', 'success');
    } catch (error) {
      showToast('更新账号恢复申请失败: ' + error.message, 'error');
    } finally {
      setActionLoading(null);
    }
  }, [ensureSuperAdmin, loadAdminData, showToast, user?.id]);

  const resetRecoveryRequestPassword = useCallback(async (request, temporaryPassword, adminNote) => {
    if (!ensureSuperAdmin()) return;

    setActionLoading(`reset_password_${request.id}`);

    try {
      const result = await accountRecoveryService.resetRecoveryRequestPassword(
        request.id,
        request.matched_user_id,
        temporaryPassword,
        adminNote
      );
      await loadAdminData(true);
      const expiresAt = result?.expiresAt
        ? new Date(result.expiresAt).toLocaleString('zh-CN')
        : null;
      const expiryText = expiresAt ? `，有效期至 ${expiresAt}` : '';
      if (result?.partial) {
        showToast(`临时密码已设置，但恢复状态记录部分失败，请检查详情${expiryText}`, 'warning');
      } else {
        showToast(`临时密码已设置${expiryText}，请引导用户加入 QQ 群 ${ACCOUNT_RECOVERY_QQ_GROUP} 获取临时密码`, 'success');
      }
    } catch (error) {
      showToast('设置临时密码失败: ' + error.message, 'error');
    } finally {
      setActionLoading(null);
    }
  }, [ensureSuperAdmin, loadAdminData, showToast]);

  return {
    // 数据状态
    users: directory.users,
    directory: { ...directory, ...directoryState, options: directoryOptions, update: updateDirectory, reload: reloadDirectory },
    repairProfile,
    announcements,
    accountRecoveryRequests,
    loading: Boolean(requiresList && (!sectionState || sectionState.loading)),
    loadError: requiresList ? sectionState?.error : null,
    actionLoading,
    reloadAdminData: loadAdminData,

    // 用户管理
    saveUser,
    deleteUser,
    resetUserPassword,

    // 公告管理
    saveAnnouncement,
    toggleAnnouncementActive,
    deleteAnnouncement,

    // 账号恢复
    updateAccountRecoveryRequest,
    resetRecoveryRequestPassword,
  };
}

export default useAdminData;
