import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AuthModalView from '../AuthModalView.jsx';

const originalScrollIntoView = Element.prototype.scrollIntoView;
const originalShowModal = HTMLDialogElement.prototype.showModal;
const originalClose = HTMLDialogElement.prototype.close;

vi.mock('../../../i18n/index.js', () => ({
  useI18n: () => ({ isEnglish: false }),
}));

vi.mock('../../captcha/AuthCaptchaBox.jsx', () => ({
  default: function MockAuthCaptchaBox() {
    return <div data-testid="auth-captcha-box">安全验证</div>;
  },
}));

function createProps(overrides = {}) {
  const noop = vi.fn();

  return {
    agreedToTerms: true,
    confirmPassword: 'Password123',
    email: 'user@example.com',
    emailCodeAction: '',
    emailCodeLoading: false,
    emailCodeValue: '',
    emailDomainError: '',
    emailLoginDisabled: false,
    emailLoginSendCount: 0,
    emailValid: true,
    error: '',
    forgotPasswordStatus: null,
    hasEmailError: false,
    captchaAction: 'register',
    captchaReady: false,
    loading: false,
    message: '',
    mode: 'register',
    oauthProviders: [],
    password: 'Password123',
    passwordResetSendCount: 0,
    recoveryRequestError: '',
    recoveryRequestForm: {
      requestType: '',
      claimedAccountCount: 1,
      verificationClaims: [{ gameUid: '', nickName: '' }],
      note: '',
    },
    recoveryRequestLoading: false,
    recoveryRequestSuccess: null,
    recoverySubmitDisabled: false,
    resendCooldown: 0,
    showDuplicateEmailPrompt: false,
    submitDisabled: true,
    username: '测试用户',
    onAddRecoveryClaim: noop,
    onAgreedToTermsChange: noop,
    onCaptchaStateChange: noop,
    onClose: noop,
    onCloseRecoveryRequest: noop,
    onConfirmPasswordChange: noop,
    onEmailChange: noop,
    onEmailCodeChange: noop,
    onEmailCodeSubmit: noop,
    onEmailLogin: noop,
    onOAuthLogin: noop,
    onOpenRecoveryRequest: noop,
    onPasswordChange: noop,
    onRecoveryClaimChange: noop,
    onRecoveryClaimedAccountCountChange: noop,
    onRecoveryNoteChange: noop,
    onRemoveRecoveryClaim: noop,
    onSkipEmailLoginCode: noop,
    onSkipPasswordResetEmail: noop,
    onSubmit: noop,
    onSubmitRecoveryRequest: noop,
    onSwitchMode: noop,
    onSwitchToForgotPassword: noop,
    onSwitchToLoginWithEmail: noop,
    onUsernameChange: noop,
    ...overrides,
  };
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
});

afterEach(() => {
  cleanup();
  Element.prototype.scrollIntoView = originalScrollIntoView;
  HTMLDialogElement.prototype.showModal = originalShowModal;
  HTMLDialogElement.prototype.close = originalClose;
  vi.restoreAllMocks();
});

describe('AuthModalView responsive registration layout', () => {
  it('keeps registration actions in the bounded dialog with a compact persistent header', () => {
    render(<AuthModalView {...createProps()} />);

    const dialog = screen.getByRole('dialog', { name: 'REGISTER' });
    const scrollRegion = screen.getByTestId('auth-modal-scroll-region');

    expect(dialog).toHaveAttribute('open');
    expect(scrollRegion.closest('.app-modal-panel')).toBe(dialog.firstElementChild);
    expect(scrollRegion).toHaveClass('p-4', 'sm:p-6');
    expect(scrollRegion).not.toHaveClass('overflow-y-auto');
    expect(screen.getByText('注册后可以先进入网站使用；邮箱验证可稍后在设置页完成。')).toBeInTheDocument();
    expect(screen.getByTestId('auth-captcha-box')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '等待验证' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '关闭账号窗口' })).toBeEnabled();
  });

  it('moves the completed registration action into view', async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    const props = createProps();
    const { rerender } = render(<AuthModalView {...props} />);
    rerender(<AuthModalView {...props} captchaReady submitDisabled={false} />);

    await waitFor(() => {
      expect(scrollIntoView).toHaveBeenCalledWith({
        behavior: 'smooth',
        block: 'nearest',
      });
    });
    expect(screen.getByRole('button', { name: '创建账号' })).toBeEnabled();
  });
});
