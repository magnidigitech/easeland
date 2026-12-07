import React, { useState, useEffect, useRef } from 'react';
import { ShieldCheck, Lock, Eye, EyeOff, CheckCircle2, AlertTriangle, X, Loader2, ArrowRight, Mail } from 'lucide-react';
import { validateResetPasswordStrength } from '../utils/passwordStrength';

export default function AuthActionModal({
  actionState,
  onClose,
  onOpenLogin,
  onVerificationSuccess
}) {
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [status, setStatus] = useState('idle'); // idle | verifying | success | error
  const [message, setMessage] = useState('');
  const onVerificationSuccessRef = useRef(onVerificationSuccess);

  useEffect(() => {
    onVerificationSuccessRef.current = onVerificationSuccess;
  }, [onVerificationSuccess]);

  useEffect(() => {
    if (!actionState) {
      setNewPassword('');
      setConfirmPassword('');
      setShowPassword(false);
      setSubmitting(false);
      setStatus('idle');
      setMessage('');
      return;
    }

    if (actionState.mode === 'verifyEmail') {
      let active = true;
      setStatus('verifying');
      setMessage('Verifying your email address...');

      fetch('/api/auth/confirm-email-verification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: actionState.token,
          email: actionState.email
        })
      })
        .then(async (res) => {
          const data = await res.json().catch(() => ({}));
          if (!active) return;
          if (!res.ok || !data?.success) {
            setStatus('error');
            setMessage(data?.error || 'This verification link has expired or has already been used.');
            return;
          }
          setStatus('success');
          setMessage(data?.message || 'Your email address has been verified successfully.');
          if (typeof onVerificationSuccessRef.current === 'function') {
            onVerificationSuccessRef.current();
          }
        })
        .catch(() => {
          if (!active) return;
          setStatus('error');
          setMessage('Unable to verify your email right now. Please try again.');
        });

      return () => {
        active = false;
      };
    }

    setStatus('idle');
    setMessage('');
  }, [actionState]);

  if (!actionState) return null;

  const isReset = actionState.mode === 'resetPassword';

  const handlePasswordSubmit = async (e) => {
    e.preventDefault();
    setMessage('');

    const strength = validateResetPasswordStrength(newPassword);
    if (!strength.valid) {
      setStatus('error');
      setMessage(strength.error);
      return;
    }

    if (newPassword !== confirmPassword) {
      setStatus('error');
      setMessage('Passwords do not match. Please re-enter carefully.');
      return;
    }

    setSubmitting(true);
    setStatus('idle');
    try {
      const res = await fetch('/api/auth/confirm-password-reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: actionState.token,
          email: actionState.email,
          newPassword
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        setStatus('error');
        setMessage(data?.error || 'Unable to reset password. Please request a fresh link.');
        return;
      }
      setStatus('success');
      setMessage(data?.message || 'Your password has been updated. You can now log in.');
      setNewPassword('');
      setConfirmPassword('');
    } catch {
      setStatus('error');
      setMessage('Network error while updating password. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-action-modal-title"
    >
      <div className="relative w-full max-w-md rounded-2xl overflow-hidden bg-white shadow-2xl border border-slate-200 animate-fadeIn">
        {/* Header */}
        <div className="bg-[#071026] px-6 py-5 text-white relative">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="absolute top-4 right-4 p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
          <div className="flex items-center gap-2.5 mb-2">
            <span className="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-amber-400/15 border border-amber-400/30 text-amber-400">
              <ShieldCheck className="w-4 h-4" />
            </span>
            <span className="text-[11px] font-bold tracking-[0.14em] uppercase text-amber-300">
              EaseLand Account Security
            </span>
          </div>
          <h2 id="auth-action-modal-title" className="text-xl font-bold text-white">
            {isReset ? 'Create a New Password' : 'Email Address Verification'}
          </h2>
          {actionState.email && (
            <p className="text-xs text-slate-300 mt-1 flex items-center gap-1.5">
              <Mail className="w-3.5 h-3.5 text-amber-400" />
              <span>{actionState.email}</span>
            </p>
          )}
        </div>

        {/* Body */}
        <div className="p-6">
          {status === 'verifying' && (
            <div className="py-8 flex flex-col items-center text-center">
              <Loader2 className="w-9 h-9 text-amber-500 animate-spin mb-3" />
              <p className="text-sm font-semibold text-slate-800">{message}</p>
            </div>
          )}

          {status === 'success' && (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 flex items-start gap-3">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-bold text-emerald-900">
                    {isReset ? 'Password Updated Successfully' : 'Email Verified Successfully'}
                  </p>
                  <p className="text-xs text-emerald-800 mt-1 leading-relaxed">{message}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  if (isReset && typeof onOpenLogin === 'function') {
                    onOpenLogin();
                  }
                }}
                className="w-full py-3 rounded-xl bg-gradient-to-r from-amber-500 to-yellow-500 hover:from-amber-400 hover:to-yellow-400 text-slate-950 font-bold text-sm shadow-md flex items-center justify-center gap-2 transition-all cursor-pointer"
              >
                <span>{isReset ? 'Log In with New Password' : 'Continue to EaseLand'}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          )}

          {isReset && status !== 'success' && (
            <form onSubmit={handlePasswordSubmit} className="space-y-4">
              {status === 'error' && message && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2.5 text-rose-700 text-xs font-medium">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{message}</span>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  New Password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Minimum 8 chars (Upper, Lower, Number)"
                    className="w-full pl-10 pr-10 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-400 focus:border-amber-400"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Confirm New Password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter your new password"
                    className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-400 focus:border-amber-400"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-3 rounded-xl bg-gradient-to-r from-amber-500 to-yellow-500 hover:from-amber-400 hover:to-yellow-400 disabled:opacity-60 text-slate-950 font-bold text-sm shadow-md flex items-center justify-center gap-2 transition-all cursor-pointer"
              >
                {submitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Updating Password...</span>
                  </>
                ) : (
                  <>
                    <span>Update Password</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
            </form>
          )}

          {!isReset && status === 'error' && (
            <div className="space-y-4">
              <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-bold text-rose-900">Verification Link Expired or Used</p>
                  <p className="text-xs text-rose-800 mt-1 leading-relaxed">{message}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="w-full py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-semibold text-sm transition-colors cursor-pointer"
              >
                Close
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
