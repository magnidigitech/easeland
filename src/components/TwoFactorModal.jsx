import React, { useState, useEffect, useRef } from 'react';
import { ShieldCheck, Lock, RefreshCw, X, AlertCircle, CheckCircle2, ArrowRight, Mail, Smartphone, ClipboardPaste } from 'lucide-react';
import { verify2FAOtp, generate2FAOtp, send2FAEmailOtp } from '../firebase/securityService.js';
import { extractSixDigitOtp, readOtpFromClipboard } from '../utils/twoFactorConfig.js';

export default function TwoFactorModal({
  isOpen,
  onClose,
  onVerifySuccess,
  userEmail = '',
  userPhone = '',
  totpSecret = null,
  twoFactorType = 'AUTHENTICATOR_APP'
}) {
  const [digits, setDigits] = useState(['', '', '', '', '', '']);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(false);
  const [loading, setLoading] = useState(false);
  const [resendCountdown, setResendCountdown] = useState(30);
  const [emailDispatchStatus, setEmailDispatchStatus] = useState('idle'); // 'idle' | 'sending' | 'sent' | 'failed'

  const isTotp = twoFactorType !== 'EMAIL' && Boolean(totpSecret || twoFactorType === 'AUTHENTICATOR_APP');
  
  const inputRefs = [
    useRef(null), useRef(null), useRef(null),
    useRef(null), useRef(null), useRef(null)
  ];

  // Dispatch 6-digit Email OTP and reflect actual delivery outcome (fail-loud)
  const dispatchEmailOtp = async (identifier, targetEmail, isCancelled = () => false) => {
    if (!targetEmail) {
      if (!isCancelled()) {
        setEmailDispatchStatus('failed');
        setError('No email address is configured on this account for Email OTP verification.');
        setResendCountdown(0);
      }
      return;
    }

    const { code } = generate2FAOtp(identifier);
    if (!isCancelled()) {
      setEmailDispatchStatus('sending');
      setError(null);
    }

    const res = await send2FAEmailOtp(targetEmail, code);
    if (isCancelled()) return;

    if (!res?.success) {
      setEmailDispatchStatus('failed');
      setError(res?.error || 'Failed to send verification code to your email. Please try again.');
      setResendCountdown(0);
      return;
    }

    setEmailDispatchStatus('sent');
    setError(null);
  };

  // Initialize 2FA Code on open (dispatch email only if not in TOTP Authenticator mode)
  useEffect(() => {
    if (!isOpen) return;

    let cancelled = false;

    // Reset inputs & status states for fresh 2FA attempt
    setDigits(['', '', '', '', '', '']);
    setError(null);
    setSuccess(false);
    setLoading(false);
    setResendCountdown(30);
    setEmailDispatchStatus('idle');

    // Auto-focus first input box
    setTimeout(() => {
      if (!cancelled) inputRefs[0]?.current?.focus();
    }, 150);

    if (!isTotp) {
      const identifier = userEmail || userPhone || 'session';
      dispatchEmailOtp(identifier, userEmail, () => cancelled);

      // Timer countdown for email resend
      const interval = setInterval(() => {
        setResendCountdown(prev => (prev > 0 ? prev - 1 : 0));
      }, 1000);

      return () => {
        cancelled = true;
        clearInterval(interval);
      };
    }

    return () => {
      cancelled = true;
    };
  }, [isOpen, userEmail, userPhone, isTotp]);

  if (!isOpen) return null;

  const handleDigitChange = (index, value) => {
    const extracted = extractSixDigitOtp(value);
    if (extracted.length === 6) {
      setDigits(extracted.split(''));
      setError(null);
      inputRefs[5]?.current?.focus();
      return;
    }

    if (!/^\d*$/.test(value)) return;
    
    const newDigits = [...digits];
    newDigits[index] = value.slice(-1);
    setDigits(newDigits);
    setError(null);

    // Auto-advance to next input field
    if (value && index < 5) {
      inputRefs[index + 1]?.current?.focus();
    }
  };

  const handleKeyDown = (index, e) => {
    if (e.key === 'Backspace' && !digits[index] && index > 0) {
      inputRefs[index - 1]?.current?.focus();
    }
  };

  const handlePaste = (e) => {
    e.preventDefault();
    const pasted = extractSixDigitOtp(e.clipboardData.getData('text'));
    if (pasted.length === 6) {
      setDigits(pasted.split(''));
      setError(null);
      inputRefs[5]?.current?.focus();
    }
  };

  const handlePasteFromClipboard = async () => {
    const res = await readOtpFromClipboard();
    if (!res.success) {
      setError(res.error);
      return;
    }
    setDigits(res.code.split(''));
    setError(null);
    inputRefs[5]?.current?.focus();
  };

  const handleResendOtp = async () => {
    if (isTotp || resendCountdown > 0) return;
    const identifier = userEmail || userPhone || 'session';
    setResendCountdown(30);
    setDigits(['', '', '', '', '', '']);
    inputRefs[0]?.current?.focus();
    await dispatchEmailOtp(identifier, userEmail);
  };

  const handleSubmit = async (e) => {
    e?.preventDefault();
    setError(null);

    const fullCode = digits.join('');
    if (fullCode.length !== 6) {
      setError('Please enter all 6 digits of the verification code.');
      return;
    }

    setLoading(true);
    const identifier = userEmail || userPhone || 'session';
    const result = await verify2FAOtp(identifier, fullCode, isTotp ? totpSecret : null);

    setLoading(false);
    if (!result.success) {
      setError(result.error);
      return;
    }

    setSuccess(true);
    setTimeout(() => {
      onVerifySuccess();
    }, 600);
  };

  const maskedEmail = userEmail
    ? userEmail.replace(/^(.{2})(.*)(@.*)$/, (_, a, b, c) => a + '***' + c)
    : '';
  const maskedPhone = userPhone && userPhone.length >= 6
    ? userPhone.slice(0, 3) + '******' + userPhone.slice(-2)
    : userPhone;
  const maskedTarget = maskedEmail || maskedPhone || 'your registered account';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/95 backdrop-blur-xl animate-in fade-in">
      <div className="bg-white w-full max-w-md rounded-3xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col">
        
        {/* HEADER */}
        <div className="bg-slate-900 text-white p-6 relative flex items-center gap-4">
          <button
            onClick={onClose}
            className="absolute top-5 right-5 text-slate-400 hover:text-white p-1.5 rounded-xl hover:bg-white/10 transition-colors cursor-pointer"
            title="Close"
          >
            <X className="w-5 h-5" />
          </button>
          
          <div className="w-12 h-12 rounded-2xl bg-amber-400/20 text-amber-400 border border-amber-400/30 flex items-center justify-center font-black text-xl shrink-0">
            {isTotp ? <Smartphone className="w-6 h-6" /> : <Mail className="w-6 h-6" />}
          </div>

          <div>
            <h3 className="text-base font-black tracking-tight text-white">Two-Factor Authentication</h3>
            <p className="text-xs text-slate-400 font-medium">
              {isTotp ? 'Authenticator App Verification' : 'Email OTP Verification'}
            </p>
          </div>
        </div>

        {/* BODY */}
        <div className="p-6 space-y-6">
          {isTotp ? (
            <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 text-center space-y-1.5">
              <div className="flex items-center justify-center gap-1.5 text-slate-800 text-xs font-black">
                <Smartphone className="w-4 h-4 text-amber-500" />
                <span>Enter Code from Authenticator App</span>
              </div>
              <p className="text-[11px] text-slate-600 font-medium leading-relaxed">
                Open <strong>Google Authenticator</strong>, <strong>Microsoft Authenticator</strong>, or your authenticator app and enter the 6-digit code for <strong>{userEmail || 'EaseLand'}</strong>.
              </p>
            </div>
          ) : (
            <>
              <div className="text-center space-y-1">
                <p className="text-xs font-semibold text-slate-600">
                  Enter the 6-digit verification code sent to
                </p>
                <strong className="text-xs font-black text-slate-900 block bg-slate-100 py-1.5 px-3 rounded-lg border border-slate-200">
                  {maskedTarget}
                </strong>
              </div>

              {/* EMAIL DISPATCH STATUS BOX */}
              {emailDispatchStatus === 'sending' && (
                <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3 text-center space-y-1">
                  <div className="flex items-center justify-center gap-1.5 text-amber-800 text-xs font-bold">
                    <RefreshCw className="w-4 h-4 text-amber-600 animate-spin" />
                    <span>Sending OTP to Your Email...</span>
                  </div>
                </div>
              )}
              {emailDispatchStatus === 'sent' && (
                <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-3 text-center space-y-1">
                  <div className="flex items-center justify-center gap-1.5 text-emerald-800 text-xs font-bold">
                    <Mail className="w-4 h-4 text-emerald-600" />
                    <span>OTP Sent to Your Email</span>
                  </div>
                  <p className="text-[11px] text-emerald-700 font-medium leading-relaxed">
                    Check your inbox for <strong>{maskedTarget}</strong> and enter the 6-digit verification code below.
                  </p>
                </div>
              )}
            </>
          )}

          {/* OTP PIN INPUT BOXES */}
          <form onSubmit={handleSubmit} className="space-y-6">
            <div className="flex items-center justify-center gap-2" onPaste={handlePaste}>
              {digits.map((digit, idx) => (
                <input
                  key={idx}
                  ref={inputRefs[idx]}
                  type="text"
                  inputMode="numeric"
                  autoComplete={idx === 0 ? 'one-time-code' : 'off'}
                  maxLength={idx === 0 ? 6 : 1}
                  value={digit}
                  onChange={(e) => handleDigitChange(idx, e.target.value)}
                  onKeyDown={(e) => handleKeyDown(idx, e)}
                  className={
                    'w-11 h-13 text-center font-mono text-xl font-black rounded-xl border-2 transition-all outline-none ' +
                    (digit
                      ? 'border-amber-400 bg-amber-50/30 text-slate-950 shadow-sm'
                      : 'border-slate-200 bg-white text-slate-900 focus:border-amber-400 focus:ring-2 focus:ring-amber-400/20')
                  }
                />
              ))}
            </div>

            <div className="flex justify-center">
              <button
                type="button"
                onClick={handlePasteFromClipboard}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-[11px] font-bold transition-colors cursor-pointer"
              >
                <ClipboardPaste className="w-3.5 h-3.5 text-amber-600" />
                <span>Paste 6-Digit Code</span>
              </button>
            </div>

            {error && (
              <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-700 text-xs font-extrabold flex items-center gap-2 animate-in fade-in">
                <AlertCircle className="w-4 h-4 shrink-0 text-rose-500" />
                <span>{error}</span>
              </div>
            )}

            {success && (
              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-800 text-xs font-extrabold flex items-center justify-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                <span>Security Code Verified! Logging in...</span>
              </div>
            )}

            {/* REFRESH OR RESEND LINK */}
            {isTotp ? (
              <div className="flex items-center justify-center gap-1.5 text-[11px] text-slate-500 font-medium bg-slate-50 py-2 rounded-xl border border-slate-100">
                <RefreshCw className="w-3.5 h-3.5 text-slate-400" />
                <span>Codes refresh automatically every 30 seconds in your app</span>
              </div>
            ) : (
              <div className="flex items-center justify-between text-xs text-slate-500 font-medium">
                <span>Didn't receive the code?</span>
                <button
                  type="button"
                  onClick={handleResendOtp}
                  disabled={resendCountdown > 0}
                  className={
                    'font-black flex items-center gap-1 ' +
                    (resendCountdown > 0
                      ? 'text-slate-400 cursor-not-allowed'
                      : 'text-amber-600 hover:text-amber-700 cursor-pointer underline')
                  }
                >
                  <RefreshCw className={'w-3 h-3 ' + (resendCountdown > 0 ? 'animate-spin' : '')} />
                  <span>{resendCountdown > 0 ? 'Resend code in ' + resendCountdown + 's' : 'Resend Code'}</span>
                </button>
              </div>
            )}

            {/* ACTION BUTTONS */}
            <div className="space-y-3 pt-2">
              <button
                type="submit"
                disabled={loading || digits.join('').length !== 6}
                className="w-full py-3.5 bg-amber-400 hover:bg-amber-500 text-slate-950 font-black text-xs rounded-xl shadow-lg hover:shadow-xl transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer"
              >
                {loading ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>Verifying...</span>
                  </>
                ) : (
                  <>
                    <span>Verify & Sign In</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>

              <div className="text-center">
                <button
                  type="button"
                  onClick={onClose}
                  className="text-xs font-bold text-slate-500 hover:text-slate-800 transition-colors cursor-pointer py-1"
                >
                  Cancel & Sign Out
                </button>
              </div>
            </div>
          </form>

        </div>

      </div>
    </div>
  );
}
