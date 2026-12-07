/**
 * Validates reset password complexity consistently on client and server.
 */
export function validateResetPasswordStrength(password = '') {
  const str = String(password || '');
  if (str.length < 8) {
    return { valid: false, error: 'Password must be at least 8 characters long.' };
  }
  if (!/[A-Z]/.test(str) || !/[a-z]/.test(str) || !/[0-9]/.test(str)) {
    return {
      valid: false,
      error: 'Password must include uppercase, lowercase, and at least one number.'
    };
  }
  return { valid: true };
}

