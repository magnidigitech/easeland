import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  Lock,
  Mail,
  Phone,
  User,
  ArrowRight,
  ArrowLeft,
  ShieldCheck,
  Check,
  AlertCircle,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  MapPin
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import TwoFactorModal from './TwoFactorModal';
import { trackRegistrationComplete } from '../utils/metaPixel.js';
import {
  validateMpinSafety,
  getTrustedMpinUser,
  getTrustedMpinAccounts,
  clearTrustedMpinUser,
  clearActiveTrustedMpinUser,
  saveTrustedMpinUser
} from '../utils/mpinDeviceStorage.js';

export default function AuthModal({ isOpen, onClose, onAuthSuccess, initialIntent = null }) {
  const {
    loginUser,
    registerUser,
    loginWithGoogle,
    sendPasswordReset,
    resetPasswordWithMobileOtp,
    sendMobileOtp,
    loginWithMobile,
    updateProfileData,
    checkAccountExists,
    verifyMpin,
    setMpin,
    checkMpinStatus
  } = useAuth();

  // Top-level Auth Method: 'mobile' (Default) or 'email'
  const [authMethod, setAuthMethod] = useState('email');

  // Mobile OTP States
  const [mobileNumber, setMobileNumber] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [isOtpSent, setIsOtpSent] = useState(false);
  const [otpTimer, setOtpTimer] = useState(0);
  const [testOtpCode, setTestOtpCode] = useState(null);

  // Email Auth States
  const [show2FAModal, setShow2FAModal] = useState(false);
  const [pending2FAData, setPending2FAData] = useState(null);
  const [mode, setMode] = useState('login'); // 'login', 'register', 'forgot', 'setup-mpin'
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [loading, setLoading] = useState(false);

  // MPIN States
  const [trustedUser, setTrustedUser] = useState(() => getTrustedMpinUser());
  const [savedMpinAccounts, setSavedMpinAccounts] = useState(() => getTrustedMpinAccounts());
  const [mpinInput, setMpinInput] = useState('');
  const [usePasswordLogin, setUsePasswordLogin] = useState(false);
  const [newMpin, setNewMpin] = useState('');
  const [confirmMpin, setConfirmMpin] = useState('');
  const [mpinPostLoginUser, setMpinPostLoginUser] = useState(null);
  const authTimerRef = useRef(null);
  const mpinSubmitTimerRef = useRef(null);

  const clearPendingAuthTimers = () => {
    if (authTimerRef.current) {
      clearTimeout(authTimerRef.current);
      authTimerRef.current = null;
    }
    if (mpinSubmitTimerRef.current) {
      clearTimeout(mpinSubmitTimerRef.current);
      mpinSubmitTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => clearPendingAuthTimers();
  }, []);

  // Forgot Password States
  const [forgotMethod, setForgotMethod] = useState('email'); // 'email'
  const [forgotPhone, setForgotPhone] = useState('');
  const [forgotOtp, setForgotOtp] = useState('');
  const [isForgotOtpSent, setIsForgotOtpSent] = useState(false);
  const [forgotOtpTimer, setForgotOtpTimer] = useState(0);
  const [forgotTestOtp, setForgotTestOtp] = useState(null);
  const [forgotNewPassword, setForgotNewPassword] = useState('');
  const [forgotConfirmPassword, setForgotConfirmPassword] = useState('');
  const [showForgotNewPassword, setShowForgotNewPassword] = useState(false);
  const [showForgotConfirmPassword, setShowForgotConfirmPassword] = useState(false);

  // Email Form State
  const [formData, setFormData] = useState({
    name: '',
    phone: '',
    email: '',
    location: '',
    password: '',
    confirmPassword: ''
  });

  const [error, setError] = useState(null);
  const [successMessage, setSuccessMessage] = useState(null);

  useEffect(() => {
    clearPendingAuthTimers();
    if (!isOpen) {
      setError(null);
      setSuccessMessage(null);
      setMpinInput('');
      setNewMpin('');
      setConfirmMpin('');
      setMpinPostLoginUser(null);
      setLoading(false);
      return;
    }

    let isActive = true;
    const saved = getTrustedMpinUser();
    const accounts = getTrustedMpinAccounts();
    setTrustedUser(saved);
    setSavedMpinAccounts(accounts);
    setMode('login');
    setMpinInput('');
    setNewMpin('');
    setConfirmMpin('');
    setMpinPostLoginUser(null);
    setUsePasswordLogin(false);
    setError(null);
    setSuccessMessage(null);
    setLoading(false);
    setShowPassword(false);
    setShowConfirmPassword(false);
    setFormData({
      name: '',
      phone: '',
      email: '',
      location: '',
      password: '',
      confirmPassword: ''
    });

    if (saved && typeof checkMpinStatus === 'function') {
      checkMpinStatus(saved.uid, saved.email)
        .then((statusRes) => {
          if (!isActive) return;
          if (statusRes && statusRes.success && statusRes.hasMpin === false) {
            clearTrustedMpinUser(saved);
            setTrustedUser(null);
            setSavedMpinAccounts(getTrustedMpinAccounts());
          }
        })
        .catch(() => {});
    }

    return () => {
      isActive = false;
    };
  }, [isOpen]);

  // Countdown timer for Mobile OTP Resend
  useEffect(() => {
    let interval = null;
    if (isOtpSent && otpTimer > 0) {
      interval = setInterval(() => {
        setOtpTimer((prev) => (prev > 0 ? prev - 1 : 0));
      }, 1000);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [isOtpSent, otpTimer]);

  // Countdown timer for Forgot Password Mobile OTP Resend
  useEffect(() => {
    let interval = null;
    if (isForgotOtpSent && forgotOtpTimer > 0) {
      interval = setInterval(() => {
        setForgotOtpTimer((prev) => (prev > 0 ? prev - 1 : 0));
      }, 1000);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [isForgotOtpSent, forgotOtpTimer]);

  if (!isOpen) return null;

  // Live Password Validation Checks
  const passLengthValid = formData.password.length >= 8;
  const passUpperValid = /[A-Z]/.test(formData.password);
  const passLowerValid = /[a-z]/.test(formData.password);
  const passDigitValid = /[0-9]/.test(formData.password);
  const passSymbolValid = /[^a-zA-Z0-9\s]/.test(formData.password);

  const isPasswordSecure =
    passLengthValid && passUpperValid && passLowerValid && passDigitValid && passSymbolValid;

  // Live Password Validation Checks for Password Reset
  const forgotPassLengthValid = forgotNewPassword.length >= 8;
  const forgotPassUpperValid = /[A-Z]/.test(forgotNewPassword);
  const forgotPassLowerValid = /[a-z]/.test(forgotNewPassword);
  const forgotPassDigitValid = /[0-9]/.test(forgotNewPassword);
  const forgotPassSymbolValid = /[^a-zA-Z0-9\s]/.test(forgotNewPassword);

  const isForgotPassSecure =
    forgotPassLengthValid &&
    forgotPassUpperValid &&
    forgotPassLowerValid &&
    forgotPassDigitValid &&
    forgotPassSymbolValid;

  // Live MPIN Safety Validation Checks
  const mpinSafetyResult = validateMpinSafety(newMpin);
  const mpinSafetyChecks = mpinSafetyResult.checks;

  // Mobile OTP: Request Code
  const handleSendMobileOtp = async () => {
    if (mode === 'register') {
      if (!formData.name || formData.name.trim().length < 2) {
        setError('Please enter your full name (minimum 2 characters).');
        return;
      }
    }

    const cleanPhone = mobileNumber.replace(/\D/g, '').slice(-10);
    if (cleanPhone.length !== 10) {
      setError('Please enter a valid 10-digit mobile number.');
      return;
    }

    setLoading(true);
    setError(null);
    setSuccessMessage(null);

    // Enforce "One PhoneNumber One Account" constraint
    if (mode === 'register') {
      const existsCheck = await checkAccountExists({ phone: cleanPhone });
      if (existsCheck.phoneExists) {
        setLoading(false);
        setError('An account already exists with this mobile number (+91 ' + cleanPhone + '). Please switch to the Log In tab.');
        return;
      }
    } else if (mode === 'login') {
      const existsCheck = await checkAccountExists({ phone: cleanPhone });
      if (!existsCheck.phoneExists) {
        setLoading(false);
        setError('No account found with mobile number +91 ' + cleanPhone + '. Please switch to the Register tab.');
        return;
      }
    }

    try {
      const res = await sendMobileOtp(cleanPhone);
      setLoading(false);
      if (res && res.success) {
        setIsOtpSent(true);
        setTestOtpCode(res.otpCode);
        setOtpTimer(30);
        setSuccessMessage('OTP code sent successfully to +91 ' + cleanPhone);
      } else {
        setError(res?.error || 'Failed to send OTP code. Please try again.');
      }
    } catch (err) {
      setLoading(false);
      setError(err?.message || 'Failed to connect to authentication server.');
    }
  };

  // Mobile OTP: Verify and Login/Register
  const handleVerifyMobileOtp = async (e) => {
    if (e && e.preventDefault) e.preventDefault();
    const cleanPhone = mobileNumber.replace(/\D/g, '').slice(-10);
    const cleanCode = otpCode.trim();

    if (!cleanCode || cleanCode.length < 4) {
      setError('Please enter the 6-digit OTP code.');
      return;
    }

    setLoading(true);
    setError(null);
    setSuccessMessage(null);

    // Safety re-check in register mode
    if (mode === 'register') {
      const existsCheck = await checkAccountExists({ phone: cleanPhone });
      if (existsCheck.phoneExists) {
        setLoading(false);
        setError('An account already exists with this mobile number (+91 ' + cleanPhone + '). Please switch to the Log In tab.');
        return;
      }
    }

    try {
      const res = await loginWithMobile(cleanPhone, cleanCode);
      setLoading(false);
      if (res && res.success) {
        if (mode === 'register' && formData.name?.trim()) {
          try {
            await updateProfileData({
              displayName: formData.name.trim(),
              name: formData.name.trim()
            });
          } catch (e) {}
        }
        if (res.isNewUser) {
          trackRegistrationComplete('mobile_otp');
        }
        if (onAuthSuccess) onAuthSuccess(res.user, initialIntent);
        onClose();
      } else {
        setError(res?.error || 'Invalid or expired OTP code. Please try again.');
      }
    } catch (err) {
      setLoading(false);
      setError(err?.message || 'Authentication error while verifying OTP.');
    }
  };

  const syncAccountMpinPresence = async (loggedUser, fallbackEmail) => {
    if (!loggedUser) return;
    const uid = loggedUser.uid || loggedUser.id;
    const email = loggedUser.email || fallbackEmail || '';
    try {
      if (typeof checkMpinStatus === 'function') {
        const statusRes = await checkMpinStatus(uid, email);
        if (statusRes && statusRes.success) {
          if (statusRes.hasMpin) {
            saveTrustedMpinUser({
              uid,
              email,
              displayName: loggedUser.displayName || loggedUser.name || 'EaseLand Member',
              avatar: loggedUser.photoURL || ''
            });
          } else {
            clearTrustedMpinUser({ uid, email });
          }
          setSavedMpinAccounts(getTrustedMpinAccounts());
          return;
        }
      }
    } catch (e) {}
    clearActiveTrustedMpinUser();
    setSavedMpinAccounts(getTrustedMpinAccounts());
  };

  const selectSavedAccountForMpin = (account) => {
    if (!account) return;
    clearPendingAuthTimers();
    saveTrustedMpinUser(account);
    setTrustedUser(account);
    setSavedMpinAccounts(getTrustedMpinAccounts());
    setUsePasswordLogin(false);
    setMode('login');
    setMpinInput('');
    setError(null);
    setSuccessMessage(null);
  };

  const handleGoogleSignIn = async () => {
    setLoading(true);
    setError(null);
    setSuccessMessage(null);
    try {
      const res = await loginWithGoogle();
      setLoading(false);
      if (res.success) {
        if (res.isRedirecting) {
          return;
        }
        if (res.requires2FA) {
          onClose();
          return;
        }
        await syncAccountMpinPresence(res.user, res.user?.email);
        if (onAuthSuccess) onAuthSuccess(res.user, initialIntent);
        onClose();
      } else {
        setError(res.error || 'Google sign-in was not completed.');
      }
    } catch (err) {
      setLoading(false);
      setError(err?.message || 'Google sign-in error.');
    }
  };

  const handleMobileFormSubmit = (e) => {
    e.preventDefault();
    if (!isOtpSent) {
      handleSendMobileOtp();
    } else {
      handleVerifyMobileOtp(e);
    }
  };

  // Forgot Password: Send Mobile OTP
  const handleSendForgotMobileOtp = async () => {
    const targetPhone = (forgotPhone || mobileNumber || formData.phone || '').replace(/\D/g, '').slice(-10);
    if (targetPhone.length !== 10) {
      setError('Please enter a valid 10-digit mobile number.');
      return;
    }

    setLoading(true);
    setError(null);
    setSuccessMessage(null);

    // Verify account existence
    const existsCheck = await checkAccountExists({ phone: targetPhone });
    if (!existsCheck.phoneExists) {
      setLoading(false);
      setError('No account found with mobile number +91 ' + targetPhone + '. Please check the number or switch to Register.');
      return;
    }

    try {
      const res = await sendMobileOtp(targetPhone);
      setLoading(false);
      if (res && res.success) {
        setIsForgotOtpSent(true);
        setForgotTestOtp(res.otpCode);
        setForgotOtpTimer(30);
        setSuccessMessage('Password reset verification code sent to +91 ' + targetPhone);
      } else {
        setError(res?.error || 'Failed to send OTP code. Please try again.');
      }
    } catch (err) {
      setLoading(false);
      setError(err?.message || 'Failed to connect to authentication server.');
    }
  };

  // Forgot Password: Reset using verified Mobile OTP
  const handleResetPasswordWithOtp = async (e) => {
    if (e && e.preventDefault) e.preventDefault();
    const targetPhone = (forgotPhone || mobileNumber || formData.phone || '').replace(/\D/g, '').slice(-10);
    const cleanCode = forgotOtp.trim();

    if (!cleanCode || cleanCode.length < 4) {
      setError('Please enter the 6-digit OTP code.');
      return;
    }

    if (!isForgotPassSecure) {
      setError('New password must meet all security requirements.');
      return;
    }

    if (forgotNewPassword !== forgotConfirmPassword) {
      setError('New password and Confirm Password do not match.');
      return;
    }

    setLoading(true);
    setError(null);
    setSuccessMessage(null);

    try {
      const res = await resetPasswordWithMobileOtp(targetPhone, cleanCode, forgotNewPassword);
      setLoading(false);
      if (res && res.success) {
        setSuccessMessage('Password reset successfully! Logging you in...');
        setTimeout(async () => {
          try {
            const loginRes = await loginWithMobile(targetPhone, cleanCode);
            if (loginRes && loginRes.success) {
              if (onAuthSuccess) onAuthSuccess(loginRes.user, initialIntent);
              onClose();
            } else {
              setMode('login');
              setAuthMethod('mobile');
            }
          } catch (e) {
            setMode('login');
            setAuthMethod('mobile');
          }
        }, 1200);
      } else {
        setError(res?.error || 'Failed to reset password. Please verify the OTP code.');
      }
    } catch (err) {
      setLoading(false);
      setError(err?.message || 'Failed to reset password.');
    }
  };

  // Forgot Password: Send Email Reset Link
  const handleSendForgotEmail = async (e) => {
    if (e && e.preventDefault) e.preventDefault();
    const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
    const cleanEmail = (formData.email || '').trim();

    if (!cleanEmail || !emailRegex.test(cleanEmail)) {
      setError('Please enter a valid email address.');
      return;
    }

    setLoading(true);
    setError(null);
    setSuccessMessage(null);

    // Verify account exists
    const existsCheck = await checkAccountExists({ email: cleanEmail });
    if (!existsCheck.emailExists) {
      setLoading(false);
      setError('No account found with email ' + cleanEmail + '. Please check the address or switch to Register.');
      return;
    }

    try {
      const result = await sendPasswordReset(cleanEmail);
      setLoading(false);
      if (result && result.success) {
        setSuccessMessage('Password reset instructions sent to ' + cleanEmail + '! Please check your inbox.');
      } else {
        setError(result?.error || 'Failed to send password reset email.');
      }
    } catch (err) {
      setLoading(false);
      setError(err?.message || 'Failed to send password reset email.');
    }
  };

  const validateForm = () => {
    setError(null);
    setSuccessMessage(null);

    if (mode === 'forgot') {
      const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
      if (!formData.email.trim() || !emailRegex.test(formData.email.trim())) {
        setError('Please enter a valid email address.');
        return false;
      }
      return true;
    }

    if (mode === 'register') {
      if (!formData.name || formData.name.trim().length < 2) {
        setError('Please enter your full name (minimum 2 characters)');
        return false;
      }
    }

    const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
    const trimmedEmail = formData.email.trim();
    if (!trimmedEmail || !emailRegex.test(trimmedEmail)) {
      setError('Please enter a valid email address.');
      return false;
    }

    if (mode === 'register') {
      const cleanPhone = formData.phone.replace(/\D/g, '');
      if (cleanPhone.length !== 10) {
        setError('Mobile number must be exactly 10 digits.');
        return false;
      }

      const cleanLocation = String(formData.location || '').trim();
      if (!cleanLocation || cleanLocation.length < 2) {
        setError('Please enter your location (city and state).');
        return false;
      }
    }

    if (mode === 'register') {
      if (!isPasswordSecure) {
        setError('Password must meet all security requirements.');
        return false;
      }

      if (formData.password !== formData.confirmPassword) {
        setError('Password and Confirm Password do not match.');
        return false;
      }
    }

    if (!formData.password) {
      setError('Please enter your password.');
      return false;
    }

    return true;
  };

  const handleEmailSubmit = async (e) => {
    e.preventDefault();
    if (!validateForm()) return;

    setLoading(true);
    setError(null);
    setSuccessMessage(null);

    if (mode === 'forgot') {
      const result = await sendPasswordReset(formData.email.trim());
      setLoading(false);
      if (result.success) {
        setSuccessMessage('Password reset link sent to your email! Please check your inbox.');
      } else {
        setError(result.error);
      }
      return;
    }

    if (mode === 'register') {
      const cleanPhone = formData.phone.replace(/\D/g, '').slice(-10);
      const cleanEmail = formData.email.trim();

      const existsCheck = await checkAccountExists({ email: cleanEmail, phone: cleanPhone });
      if (existsCheck.emailExists) {
        setLoading(false);
        setError('An account already exists with this email address (' + cleanEmail + '). Please log in instead.');
        return;
      }
      if (existsCheck.phoneExists) {
        setLoading(false);
        setError('An account already exists with this mobile number (+91 ' + cleanPhone + '). Please log in instead.');
        return;
      }

      const result = await registerUser(
        cleanEmail,
        formData.password,
        formData.name.trim(),
        cleanPhone,
        formData.location.trim()
      );

      setLoading(false);
      if (!result.success) {
        setError(result.error);
        return;
      }

      trackRegistrationComplete('email');
      setMpinPostLoginUser(result.user);
      setMode('setup-mpin');
      return;
    } else {
      const result = await loginUser(formData.email.trim(), formData.password);
      setLoading(false);
      if (!result.success) {
        setError(result.error);
        return;
      }

      if (result.requires2FA) {
        onClose();
        return;
      }

      await syncAccountMpinPresence(result.user, formData.email.trim());
      if (onAuthSuccess) onAuthSuccess(result.user, initialIntent);
      onClose();
    }
  };

  const handleMpinLogin = async (e) => {
    if (e && e.preventDefault) e.preventDefault();
    if (!mpinInput || mpinInput.length !== 4) {
      setError('Please enter your 4-digit MPIN.');
      return;
    }
    if (!trustedUser) {
      setError('No saved account found on this device. Please log in with password.');
      return;
    }

    setLoading(true);
    setError(null);
    setSuccessMessage(null);

    try {
      const res = await verifyMpin({
        uid: trustedUser.uid,
        email: trustedUser.email,
        mpin: mpinInput
      });

      setLoading(false);
      if (res && res.success) {
        setSuccessMessage('MPIN verified! Welcome back.');
        clearPendingAuthTimers();
        authTimerRef.current = setTimeout(() => {
          setSuccessMessage(null);
          setMpinInput('');
          if (onAuthSuccess) onAuthSuccess(res.user || trustedUser, initialIntent);
          onClose();
        }, 400);
      } else {
        setError(res?.error || 'Incorrect MPIN. Please try again.');
        setMpinInput('');
      }
    } catch (err) {
      setLoading(false);
      setError(err?.message || 'Failed to verify MPIN.');
    }
  };

  const handleSetMpinSubmit = async (e) => {
    if (e && e.preventDefault) e.preventDefault();
    const safety = validateMpinSafety(newMpin);
    if (!safety.valid) {
      setError(safety.error);
      return;
    }
    if (newMpin !== confirmMpin) {
      setError('Confirm MPIN does not match.');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const res = await setMpin(newMpin);
      setLoading(false);
      if (res && res.success) {
        if (mpinPostLoginUser) {
          saveTrustedMpinUser({
            uid: mpinPostLoginUser.uid,
            email: mpinPostLoginUser.email || formData.email.trim(),
            displayName: mpinPostLoginUser.displayName || formData.name.trim() || 'EaseLand Member'
          });
          setSavedMpinAccounts(getTrustedMpinAccounts());
        }
        setSuccessMessage('4-digit MPIN created successfully!');
        clearPendingAuthTimers();
        authTimerRef.current = setTimeout(() => {
          setSuccessMessage(null);
          setNewMpin('');
          setConfirmMpin('');
          if (onAuthSuccess && mpinPostLoginUser) {
            onAuthSuccess(mpinPostLoginUser, initialIntent);
          }
          onClose();
        }, 500);
      } else {
        setError(res?.error || 'Failed to set MPIN.');
      }
    } catch (err) {
      setLoading(false);
      setError(err?.message || 'Failed to set MPIN.');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-950/95 backdrop-blur-xl animate-in fade-in">
      <div
        className={`bg-white w-full ${
          mode === 'register' ? 'max-w-lg' : 'max-w-md'
        } rounded-t-3xl sm:rounded-2xl shadow-2xl border border-brand-bordergray overflow-hidden transition-all duration-200 max-h-[92dvh] sm:max-h-[90vh] flex flex-col`}
      >
        {/* MODAL HEADER */}
        <div className="bg-brand-charcoal text-white p-5 sm:p-6 relative">
          <button
            onClick={onClose}
            className="absolute top-5 right-5 text-gray-400 hover:text-white p-1 rounded-lg transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>

          <div className="flex items-center gap-3 mb-2">
            <img
              src="/easeland_emblem.svg"
              alt="EaseLand Logo"
              className="h-9 w-auto object-contain"
            />
            <div>
              <span className="text-xl font-extrabold tracking-tight text-white font-sans">
                Ease<span className="text-brand-yellow">Land</span>
              </span>
              <span className="block text-[9px] uppercase tracking-widest text-gray-400 font-semibold">
                Direct Property Platform
              </span>
            </div>
          </div>

          <h3 className="text-base sm:text-lg font-bold text-white">
            {mode === 'setup-mpin'
              ? 'Create Fast-Login MPIN'
              : mode === 'forgot'
              ? 'Reset Your Password'
              : mode === 'register'
              ? 'Create Your EaseLand Account'
              : (trustedUser && !usePasswordLogin)
              ? ('Welcome back, ' + (trustedUser.displayName || 'Member'))
              : 'Log In to EaseLand'}
          </h3>
          <p className="text-xs text-gray-300 mt-0.5 font-medium">
            {mode === 'setup-mpin'
              ? 'Set a 4-digit PIN for quick, secure access on this browser.'
              : initialIntent === 'post-property'
              ? 'Please log in or sign up to post and manage your property listing.'
              : mode === 'register'
              ? 'Join thousands of buyers, sellers, and agents across India.'
              : (trustedUser && !usePasswordLogin)
              ? 'Enter your 4-digit MPIN to quickly unlock your account.'
              : 'Welcome back! Access your properties, wishlist, and leads.'}
          </p>
        </div>

        {/* TAB BODY */}
        {mode === 'forgot' ? (
          <div className="p-5 sm:p-6 space-y-4 overflow-y-auto no-scrollbar flex-1 flex flex-col justify-between">
            <div>
              {/* BACK BUTTON & BADGE */}
              <div className="flex items-center justify-between mb-3">
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError(null);
                    setSuccessMessage(null);
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-extrabold text-slate-700 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 px-3 py-1.5 rounded-lg cursor-pointer transition-colors"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back to Log In</span>
                </button>
                <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">Account Recovery</span>
              </div>

              {/* ALERTS */}
              {error && (
                <div className="mb-3 p-3 bg-red-50 border border-red-200 text-red-700 text-xs font-semibold rounded-xl flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              {successMessage && (
                <div className="mb-3 p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold rounded-xl flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <span>{successMessage}</span>
                </div>
              )}

              {/* EMAIL RESET LINK FORM */}
              <form onSubmit={handleSendForgotEmail} className="space-y-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Registered Email Address</label>
                  <div className="relative">
                    <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                    <input
                      type="email"
                      required
                      placeholder="Enter your registered email address"
                      value={formData.email}
                      onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                      className="w-full pl-10 pr-4 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:ring-2 focus:ring-amber-400 focus:outline-none"
                      autoFocus
                    />
                  </div>
                  <p className="text-[11px] text-gray-500 mt-1.5 font-medium">
                    We will send an email with secure instructions to reset your password.
                  </p>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full bg-brand-yellow hover:bg-brand-yellowHover text-brand-charcoal font-black text-sm py-2.5 rounded-xl shadow-md flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-60"
                >
                  {loading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin text-slate-950" />
                      <span>Sending Instructions...</span>
                    </>
                  ) : (
                    <>
                      <span>Send Password Reset Link</span>
                      <ArrowRight className="w-4 h-4" />
                    </>
                  )}
                </button>
              </form>
            </div>

            <div className="text-xs text-gray-500 font-medium text-center pt-3 mt-1 border-t border-gray-100">
              <span>Remembered your password? </span>
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError(null);
                  setSuccessMessage(null);
                }}
                className="font-extrabold text-amber-600 hover:text-amber-800 underline cursor-pointer ml-1"
              >
                Log In Here
              </button>
            </div>
          </div>
        ) : mode === 'setup-mpin' ? (
          <div className="p-5 sm:p-6 space-y-4 overflow-y-auto no-scrollbar flex-1 flex flex-col justify-between">
            <div>
              {/* ALERTS */}
              {error && (
                <div className="mb-3 p-3 bg-red-50 border border-red-200 text-red-700 text-xs font-semibold rounded-xl flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              {successMessage && (
                <div className="mb-3 p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold rounded-xl flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <span>{successMessage}</span>
                </div>
              )}

              <form onSubmit={handleSetMpinSubmit} className="space-y-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Enter 4-Digit MPIN
                  </label>
                  <div className="relative">
                    <KeyRound className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                    <input
                      type="password"
                      inputMode="numeric"
                      required
                      maxLength={4}
                      placeholder="••••"
                      value={newMpin}
                      onChange={(e) => {
                        const val = e.target.value.replace(/\D/g, '').slice(0, 4);
                        setNewMpin(val);
                      }}
                      className="w-full pl-10 pr-4 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-center text-lg font-black tracking-[0.5em] text-slate-900 focus:bg-white focus:ring-2 focus:ring-amber-400 focus:outline-none"
                      autoFocus
                    />
                  </div>
                </div>

                {/* MPIN SAFETY CHECKLIST */}
                <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-extrabold text-slate-600 text-[11px] uppercase tracking-wider">
                      PIN Security Rules
                    </span>
                    <span className="text-[10px] text-emerald-800 font-bold bg-emerald-100 px-2 py-0.5 rounded-full">
                      Bank-Grade Security
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1">
                    <div className={'flex items-center gap-1.5 text-[11px] font-bold ' + (mpinSafetyChecks.is4Digits ? 'text-emerald-700' : 'text-gray-400')}>
                      <Check className={'w-3.5 h-3.5 ' + (mpinSafetyChecks.is4Digits ? 'text-emerald-600' : 'text-gray-300')} />
                      <span>Exactly 4 digits</span>
                    </div>
                    <div className={'flex items-center gap-1.5 text-[11px] font-bold ' + (mpinSafetyChecks.notRepetitive ? 'text-emerald-700' : 'text-gray-400')}>
                      <Check className={'w-3.5 h-3.5 ' + (mpinSafetyChecks.notRepetitive ? 'text-emerald-600' : 'text-gray-300')} />
                      <span>No repeating digits (1111)</span>
                    </div>
                    <div className={'flex items-center gap-1.5 text-[11px] font-bold ' + (mpinSafetyChecks.notSequential ? 'text-emerald-700' : 'text-gray-400')}>
                      <Check className={'w-3.5 h-3.5 ' + (mpinSafetyChecks.notSequential ? 'text-emerald-600' : 'text-gray-300')} />
                      <span>No sequences (1234, 4321)</span>
                    </div>
                    <div className={'flex items-center gap-1.5 text-[11px] font-bold ' + (mpinSafetyChecks.notPattern ? 'text-emerald-700' : 'text-gray-400')}>
                      <Check className={'w-3.5 h-3.5 ' + (mpinSafetyChecks.notPattern ? 'text-emerald-600' : 'text-gray-300')} />
                      <span>No common patterns (2580)</span>
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Confirm 4-Digit MPIN
                  </label>
                  <div className="relative">
                    <KeyRound className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                    <input
                      type="password"
                      inputMode="numeric"
                      required
                      maxLength={4}
                      placeholder="••••"
                      value={confirmMpin}
                      onChange={(e) => {
                        const val = e.target.value.replace(/\D/g, '').slice(0, 4);
                        setConfirmMpin(val);
                      }}
                      className="w-full pl-10 pr-4 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-center text-lg font-black tracking-[0.5em] text-slate-900 focus:bg-white focus:ring-2 focus:ring-amber-400 focus:outline-none"
                    />
                  </div>
                  {confirmMpin && confirmMpin.length === 4 && newMpin !== confirmMpin && (
                    <p className="text-[11px] text-red-600 font-semibold mt-1">MPIN confirmation does not match.</p>
                  )}
                </div>

                <div className="flex gap-2 pt-2">
                  <button
                    type="submit"
                    disabled={loading || !mpinSafetyResult.valid || newMpin !== confirmMpin}
                    className="flex-1 bg-brand-yellow hover:bg-brand-yellowHover text-brand-charcoal font-black text-xs sm:text-sm py-2.5 rounded-xl shadow-md flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-50"
                  >
                    {loading ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin text-slate-950" />
                        <span>Saving MPIN...</span>
                      </>
                    ) : (
                      <>
                        <span>Save MPIN</span>
                        <ArrowRight className="w-4 h-4" />
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      if (onAuthSuccess && mpinPostLoginUser) {
                        onAuthSuccess(mpinPostLoginUser, initialIntent);
                      }
                      onClose();
                    }}
                    className="px-4 py-2.5 bg-gray-100 hover:bg-gray-200 text-slate-700 font-extrabold text-xs rounded-xl cursor-pointer transition-colors"
                  >
                    Skip
                  </button>
                </div>
              </form>
            </div>
          </div>
        ) : (trustedUser && !usePasswordLogin && mode === 'login') ? (
          <div className="p-5 sm:p-6 space-y-4 overflow-y-auto no-scrollbar flex-1 flex flex-col justify-between">
            <div>
              {/* TRUSTED USER BADGE */}
              <div className="flex items-center gap-3 p-3 bg-slate-50 border border-slate-200/80 rounded-2xl mb-4">
                <div className="w-11 h-11 rounded-full bg-amber-400 text-slate-950 font-black flex items-center justify-center text-base shadow-sm shrink-0">
                  {trustedUser.displayName ? trustedUser.displayName.charAt(0).toUpperCase() : 'E'}
                </div>
                <div className="flex-1 min-w-0">
                  <h4 className="text-xs font-black text-slate-900 truncate">
                    {trustedUser.displayName || 'EaseLand Member'}
                  </h4>
                  <p className="text-[11px] font-semibold text-slate-500 truncate">
                    {trustedUser.email}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    clearPendingAuthTimers();
                    clearActiveTrustedMpinUser();
                    setTrustedUser(null);
                    setSavedMpinAccounts(getTrustedMpinAccounts());
                    setUsePasswordLogin(true);
                    setMpinInput('');
                    setError(null);
                    setSuccessMessage(null);
                  }}
                  className="text-[11px] font-bold text-amber-700 hover:text-amber-900 underline shrink-0 cursor-pointer"
                >
                  Switch
                </button>
              </div>

              {/* ALERTS */}
              {error && (
                <div className="mb-3 p-3 bg-red-50 border border-red-200 text-red-700 text-xs font-semibold rounded-xl flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              {successMessage && (
                <div className="mb-3 p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold rounded-xl flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <span>{successMessage}</span>
                </div>
              )}

              {/* 4-DIGIT MPIN FORM */}
              <form onSubmit={handleMpinLogin} className="space-y-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 text-center mb-2">
                    Enter 4-Digit MPIN
                  </label>
                  <div className="relative max-w-xs mx-auto">
                    <input
                      type="password"
                      inputMode="numeric"
                      required
                      maxLength={4}
                      placeholder="••••"
                      value={mpinInput}
                      onChange={(e) => {
                        const val = e.target.value.replace(/\D/g, '').slice(0, 4);
                        setMpinInput(val);
                        if (mpinSubmitTimerRef.current) {
                          clearTimeout(mpinSubmitTimerRef.current);
                          mpinSubmitTimerRef.current = null;
                        }
                        if (val.length === 4) {
                          mpinSubmitTimerRef.current = setTimeout(() => {
                            const btn = document.getElementById('mpin-unlock-submit-btn');
                            if (btn) btn.click();
                          }, 100);
                        }
                      }}
                      className="w-full py-3 bg-gray-50 border-2 border-amber-400 rounded-2xl text-center text-2xl font-black tracking-[0.6em] text-slate-900 focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-400"
                      autoFocus
                    />
                  </div>
                  <p className="text-[11px] text-gray-500 text-center mt-2 font-medium">
                    Protected by device-bound MPIN security.
                  </p>
                </div>

                <button
                  id="mpin-unlock-submit-btn"
                  type="submit"
                  disabled={loading || mpinInput.length !== 4}
                  className="w-full bg-brand-yellow hover:bg-brand-yellowHover text-brand-charcoal font-black text-sm py-2.5 rounded-xl shadow-md flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-50"
                >
                  {loading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin text-slate-950" />
                      <span>Verifying PIN...</span>
                    </>
                  ) : (
                    <>
                      <span>Unlock Account</span>
                      <ArrowRight className="w-4 h-4" />
                    </>
                  )}
                </button>
              </form>

              {/* SWITCH TO PASSWORD / FORGOT MPIN */}
              <div className="mt-4 pt-3 border-t border-gray-100 flex items-center justify-between text-xs">
                <button
                  type="button"
                  onClick={() => {
                    clearPendingAuthTimers();
                    setFormData({ ...formData, email: trustedUser.email });
                    setMode('forgot');
                    setError(null);
                    setSuccessMessage(null);
                  }}
                  className="font-bold text-amber-700 hover:text-amber-900 underline cursor-pointer"
                >
                  Forgot MPIN?
                </button>

                <button
                  type="button"
                  onClick={() => {
                    clearPendingAuthTimers();
                    setUsePasswordLogin(true);
                    setMpinInput('');
                    setFormData({ ...formData, email: trustedUser.email, password: '' });
                    setError(null);
                    setSuccessMessage(null);
                  }}
                  className="font-bold text-slate-600 hover:text-slate-900 underline cursor-pointer"
                >
                  Log in with Password
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="p-5 sm:p-6 space-y-4 overflow-y-auto no-scrollbar flex-1 flex flex-col justify-between">
            <div>
              {/* QUICK UNLOCK SAVED MPIN ACCOUNTS SWITCHER */}
              {mode === 'login' && savedMpinAccounts.length > 0 && (
                <div className="mb-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-black uppercase tracking-wider text-slate-500 flex items-center gap-1">
                      <KeyRound className="w-3 h-3 text-amber-600" />
                      <span>Quick Unlock Saved Account (Requires MPIN)</span>
                    </span>
                  </div>
                  <div className="space-y-1.5 max-h-36 overflow-y-auto custom-scrollbar">
                    {savedMpinAccounts.map((acct) => (
                      <div
                        key={acct.uid || acct.email}
                        className="flex items-center gap-2 p-2 bg-amber-50/70 hover:bg-amber-100/70 border border-amber-200 rounded-xl transition-colors"
                      >
                        <button
                          type="button"
                          onClick={() => selectSavedAccountForMpin(acct)}
                          className="flex items-center gap-2.5 flex-1 min-w-0 text-left cursor-pointer"
                        >
                          <div className="w-8 h-8 rounded-full bg-amber-400 text-slate-950 font-black text-xs flex items-center justify-center shrink-0">
                            {(acct.displayName || acct.email || 'E').charAt(0).toUpperCase()}
                          </div>
                          <div className="min-w-0 flex-1">
                            <span className="block text-xs font-extrabold text-slate-900 truncate">
                              {acct.displayName || 'EaseLand Member'}
                            </span>
                            <span className="block text-[10px] font-semibold text-slate-500 truncate">
                              {acct.email}
                            </span>
                          </div>
                          <span className="text-[10px] font-black text-amber-900 bg-amber-200/80 px-2 py-0.5 rounded-full shrink-0">
                            Enter MPIN
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            clearTrustedMpinUser(acct);
                            setSavedMpinAccounts(getTrustedMpinAccounts());
                            if (trustedUser && (trustedUser.uid === acct.uid || trustedUser.email === acct.email)) {
                              setTrustedUser(null);
                            }
                          }}
                          className="p-1 text-slate-400 hover:text-rose-600 rounded-lg cursor-pointer shrink-0"
                          title="Remove saved account from this device"
                          aria-label={'Remove ' + (acct.email || 'saved account') + ' from this device'}
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* ALERTS */}
              {error && (
                <div className="mb-3 p-3 bg-red-50 border border-red-200 text-red-700 text-xs font-semibold rounded-xl flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              {successMessage && (
                <div className="mb-3 p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold rounded-xl flex items-start gap-2">
                  <Check className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <span>{successMessage}</span>
                </div>
              )}

              {/* EMAIL & PASSWORD FORM */}
              <form onSubmit={handleEmailSubmit} className="space-y-3">
                  {mode === 'register' ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {/* FULL NAME */}
                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Full Name</label>
                        <div className="relative">
                          <User className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                          <input
                            type="text"
                            required
                            placeholder="Enter full name"
                            value={formData.name}
                            onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                            className="w-full pl-9 pr-3 py-2 bg-gray-50 border border-gray-300 rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:ring-2 focus:ring-amber-400 focus:outline-none"
                            autoFocus
                          />
                        </div>
                      </div>

                      {/* MOBILE NUMBER */}
                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">
                          Mobile Number (10 Digits)
                        </label>
                        <div className="relative">
                          <Phone className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                          <input
                            type="tel"
                            required
                            maxLength={10}
                            placeholder="10-digit mobile number"
                            value={formData.phone}
                            onChange={(e) =>
                              setFormData({ ...formData, phone: e.target.value.replace(/\D/g, '') })
                            }
                            className="w-full pl-9 pr-3 py-2 bg-gray-50 border border-gray-300 rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:ring-2 focus:ring-amber-400 focus:outline-none"
                          />
                        </div>
                      </div>

                      {/* EMAIL */}
                      <div className="sm:col-span-2">
                        <label className="block text-xs font-bold text-slate-700 mb-1">Email Address</label>
                        <div className="relative">
                          <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                          <input
                            type="email"
                            required
                            placeholder="Enter email address"
                            value={formData.email}
                            onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                            className="w-full pl-9 pr-3 py-2 bg-gray-50 border border-gray-300 rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:ring-2 focus:ring-amber-400 focus:outline-none"
                          />
                        </div>
                      </div>

                      {/* LOCATION */}
                      <div className="sm:col-span-2">
                        <label className="block text-xs font-bold text-slate-700 mb-1">Location (City & State)</label>
                        <div className="relative">
                          <MapPin className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                          <input
                            type="text"
                            required
                            placeholder="Enter city & state (e.g., Vijayawada, AP)"
                            value={formData.location}
                            onChange={(e) => setFormData({ ...formData, location: e.target.value })}
                            className="w-full pl-9 pr-3 py-2 bg-gray-50 border border-gray-300 rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:ring-2 focus:ring-amber-400 focus:outline-none"
                          />
                        </div>
                      </div>

                      {/* PASSWORD */}
                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Password</label>
                        <div className="relative">
                          <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                          <input
                            type={showPassword ? 'text' : 'password'}
                            required
                            placeholder="Create password"
                            value={formData.password}
                            onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                            className="w-full pl-9 pr-8 py-2 bg-gray-50 border border-gray-300 rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:ring-2 focus:ring-amber-400 focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setShowPassword(!showPassword)}
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-1 cursor-pointer"
                            title={showPassword ? 'Hide password' : 'Show password'}
                          >
                            {showPassword ? <EyeOff className="w-3.5 h-3.5 text-slate-700" /> : <Eye className="w-3.5 h-3.5 text-slate-400" />}
                          </button>
                        </div>
                      </div>

                      {/* CONFIRM PASSWORD */}
                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Confirm Password</label>
                        <div className="relative">
                          <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                          <input
                            type={showConfirmPassword ? 'text' : 'password'}
                            required
                            placeholder="Confirm password"
                            value={formData.confirmPassword || ''}
                            onChange={(e) =>
                              setFormData({ ...formData, confirmPassword: e.target.value })
                            }
                            className="w-full pl-9 pr-8 py-2 bg-gray-50 border border-gray-300 rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:ring-2 focus:ring-amber-400 focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-1 cursor-pointer"
                            title={showConfirmPassword ? 'Hide password' : 'Show password'}
                          >
                            {showConfirmPassword ? <EyeOff className="w-3.5 h-3.5 text-slate-700" /> : <Eye className="w-3.5 h-3.5 text-slate-400" />}
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    /* LOGIN MODE INPUTS */
                    <div className="space-y-3">
                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">Email Address</label>
                        <div className="relative">
                          <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                          <input
                            type="email"
                            required
                            placeholder="Enter your email address"
                            value={formData.email}
                            onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                            className="w-full pl-10 pr-4 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:ring-2 focus:ring-amber-400 focus:outline-none"
                            autoFocus
                          />
                        </div>
                      </div>

                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="text-xs font-bold text-slate-700">Password</label>
                          <button
                            type="button"
                            onClick={() => {
                              setMode('forgot');
                              setError(null);
                              setSuccessMessage(null);
                            }}
                            className="text-[11px] font-bold text-amber-600 hover:text-amber-800 underline cursor-pointer"
                          >
                            Forgot password?
                          </button>
                        </div>
                        <div className="relative">
                          <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                          <input
                            type={showPassword ? 'text' : 'password'}
                            required
                            placeholder="Enter account password"
                            value={formData.password}
                            onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                            className="w-full pl-10 pr-10 py-2.5 bg-gray-50 border border-gray-300 rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:ring-2 focus:ring-amber-400 focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setShowPassword(!showPassword)}
                            className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-1 cursor-pointer"
                            title={showPassword ? 'Hide password' : 'Show password'}
                          >
                            {showPassword ? <EyeOff className="w-4 h-4 text-slate-700" /> : <Eye className="w-4 h-4 text-slate-400 hover:text-slate-600" />}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* PASSWORD REQUIREMENTS CHECKLIST */}
                  {mode === 'register' && (
                    <div className="p-2.5 bg-gray-50 rounded-xl border border-gray-200 space-y-1 text-[11px]">
                      <span className="font-extrabold text-gray-500 block uppercase tracking-wider text-[10px]">
                        Password Requirements:
                      </span>
                      <div className="grid grid-cols-2 gap-x-3 gap-y-0.5">
                        <div className={`flex items-center gap-1.5 font-bold ${passLengthValid ? 'text-emerald-700' : 'text-gray-400'}`}>
                          <Check className={`w-3 h-3 ${passLengthValid ? 'text-emerald-600' : 'text-gray-300'}`} />
                          <span>8+ Characters</span>
                        </div>
                        <div className={`flex items-center gap-1.5 font-bold ${passUpperValid ? 'text-emerald-700' : 'text-gray-400'}`}>
                          <Check className={`w-3 h-3 ${passUpperValid ? 'text-emerald-600' : 'text-gray-300'}`} />
                          <span>1 Capital (A-Z)</span>
                        </div>
                        <div className={`flex items-center gap-1.5 font-bold ${passLowerValid ? 'text-emerald-700' : 'text-gray-400'}`}>
                          <Check className={`w-3 h-3 ${passLowerValid ? 'text-emerald-600' : 'text-gray-300'}`} />
                          <span>1 Small (a-z)</span>
                        </div>
                        <div className={`flex items-center gap-1.5 font-bold ${passDigitValid ? 'text-emerald-700' : 'text-gray-400'}`}>
                          <Check className={`w-3 h-3 ${passDigitValid ? 'text-emerald-600' : 'text-gray-300'}`} />
                          <span>1 Digit (0-9)</span>
                        </div>
                        <div className={`flex items-center gap-1.5 font-bold col-span-2 ${passSymbolValid ? 'text-emerald-700' : 'text-gray-400'}`}>
                          <Check className={`w-3 h-3 ${passSymbolValid ? 'text-emerald-600' : 'text-gray-300'}`} />
                          <span>1 Special Symbol (!@#...)</span>
                        </div>
                      </div>
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full bg-brand-yellow hover:bg-brand-yellowHover text-brand-charcoal font-black text-sm py-2.5 rounded-xl shadow-md flex items-center justify-center gap-2 transition-all mt-1 cursor-pointer disabled:opacity-60"
                  >
                    {loading ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin text-slate-950" />
                        <span>Processing...</span>
                      </>
                    ) : (
                      <>
                        <span>{mode === 'login' ? 'Log In to EaseLand' : 'Create Account & Continue'}</span>
                        <ArrowRight className="w-4 h-4" />
                      </>
                    )}
                  </button>
                </form>

              {/* DIVIDER: OR CONTINUE WITH */}
              <div className="relative my-3">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-gray-200" />
                </div>
                <div className="relative flex justify-center text-xs">
                  <span className="bg-white px-3 text-gray-500 font-semibold">or continue with</span>
                </div>
              </div>

              {/* GOOGLE CONTINUATION BUTTON */}
              <button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={loading}
                className="w-full bg-white hover:bg-gray-50 text-slate-700 font-bold text-xs py-2.5 px-4 rounded-xl border border-gray-300 shadow-xs flex items-center justify-center gap-2.5 transition-all cursor-pointer hover:border-gray-400 disabled:opacity-60"
              >
                <svg className="w-4 h-4" viewBox="0 0 24 24">
                  <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                  <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                  <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                  <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
                </svg>
                <span>Continue with Google</span>
              </button>
            </div>

            {/* BOTTOM SWITCHER */}
            <div className="text-xs text-gray-500 font-medium text-center pt-3 mt-1 border-t border-gray-100 flex flex-col gap-1.5">
              {mode === 'login' ? (
                <>
                  <div>
                    Don't have an account?{' '}
                    <button
                      type="button"
                      onClick={() => {
                        setMode('register');
                        setError(null);
                        setSuccessMessage(null);
                      }}
                      className="font-extrabold text-amber-600 hover:text-amber-800 underline cursor-pointer ml-1"
                    >
                      Register New Account
                    </button>
                  </div>
                  <div className="text-[11px] text-gray-400">
                    Trouble remembering password?{' '}
                    <button
                      type="button"
                      onClick={() => {
                        setMode('forgot');
                        setError(null);
                        setSuccessMessage(null);
                      }}
                      className="font-bold text-slate-600 hover:text-amber-700 underline cursor-pointer ml-0.5"
                    >
                      Reset here
                    </button>
                  </div>
                </>
              ) : (
                <span>
                  Already have an account?{' '}
                  <button
                    type="button"
                    onClick={() => {
                      setMode('login');
                      setError(null);
                      setSuccessMessage(null);
                    }}
                    className="font-extrabold text-amber-600 hover:text-amber-800 underline cursor-pointer ml-1"
                  >
                    Log In
                  </button>
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      {show2FAModal && (
        <TwoFactorModal
          isOpen={show2FAModal}
          onClose={() => setShow2FAModal(false)}
          userEmail={pending2FAData?.email || formData.email}
          userPhone={pending2FAData?.phone || ''}
          onVerifySuccess={() => {
            setShow2FAModal(false);
            if (onAuthSuccess) onAuthSuccess(pending2FAData?.user, initialIntent);
            onClose();
          }}
        />
      )}
    </div>
  );
}
