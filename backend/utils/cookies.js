const ACCESS_MAX_AGE_MS = 15 * 60 * 1000;
const REFRESH_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const CSRF_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const getCommonCookieAttributes = ({ httpOnly = true, path = '/' } = {}) => {
  const isProd = process.env.NODE_ENV === 'production';
  const attrs = {
    httpOnly,
    secure: isProd,
    sameSite: isProd ? 'none' : 'lax',
    path,
  };
  if (process.env.COOKIE_DOMAIN) {
    attrs.domain = process.env.COOKIE_DOMAIN;
  }
  return attrs;
};

const getAccessCookieOptions = () => ({
  ...getCommonCookieAttributes({ httpOnly: true, path: '/' }),
  maxAge: ACCESS_MAX_AGE_MS,
});

const getRefreshCookieOptions = () => ({
  ...getCommonCookieAttributes({ httpOnly: true, path: '/api/auth' }),
  maxAge: REFRESH_MAX_AGE_MS,
});

const getCsrfCookieOptions = () => ({
  ...getCommonCookieAttributes({ httpOnly: false, path: '/' }),
  maxAge: CSRF_MAX_AGE_MS,
});

const setAuthCookies = (res, accessToken, refreshToken) => {
  res.cookie('accessToken', accessToken, getAccessCookieOptions());
  res.cookie('refreshToken', refreshToken, getRefreshCookieOptions());
};

const clearAuthCookies = (res) => {
  res.clearCookie('accessToken', getCommonCookieAttributes({ httpOnly: true, path: '/' }));
  res.clearCookie('refreshToken', getCommonCookieAttributes({ httpOnly: true, path: '/api/auth' }));
};

const clearCsrfCookie = (res) => {
  res.clearCookie('csrfToken', getCommonCookieAttributes({ httpOnly: false, path: '/' }));
};

module.exports = {
  ACCESS_MAX_AGE_MS,
  REFRESH_MAX_AGE_MS,
  CSRF_MAX_AGE_MS,
  getCommonCookieAttributes,
  getAccessCookieOptions,
  getRefreshCookieOptions,
  getCsrfCookieOptions,
  setAuthCookies,
  clearAuthCookies,
  clearCsrfCookie,
};

