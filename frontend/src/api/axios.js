import axios from 'axios';

const api = axios.create({
  baseURL: '/api',
  withCredentials: true, // Essential: sends httpOnly cookies on every request
  headers: { 'Content-Type': 'application/json' },
});

const MUTATING_METHODS = new Set(['post', 'put', 'patch', 'delete']);

// In-memory CSRF token cache (also synced from cookie when same-origin)
let cachedCsrfToken = null;
let csrfFetchPromise = null;

const readCsrfFromCookie = () => {
  if (typeof document === 'undefined' || !document.cookie) return null;
  const match = document.cookie.match(/(?:^|;\s*)csrfToken=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : null;
};

export const setCachedCsrfToken = (token) => {
  if (token) cachedCsrfToken = token;
};

export const clearCachedCsrfToken = () => {
  cachedCsrfToken = null;
};

export const ensureCsrfToken = async (forceRefresh = false) => {
  if (!forceRefresh) {
    const existing = cachedCsrfToken || readCsrfFromCookie();
    if (existing) {
      cachedCsrfToken = existing;
      return existing;
    }
  }

  if (!csrfFetchPromise) {
    csrfFetchPromise = api
      .get('/auth/csrf-token')
      .then((res) => {
        const token = res.data?.csrfToken || readCsrfFromCookie();
        cachedCsrfToken = token || null;
        return cachedCsrfToken;
      })
      .finally(() => {
        csrfFetchPromise = null;
      });
  }

  return csrfFetchPromise;
};

// ── Request Interceptor: Attach CSRF token on state-changing requests ─────────
api.interceptors.request.use(async (config) => {
  const method = (config.method || 'get').toLowerCase();
  if (MUTATING_METHODS.has(method) && !config.url?.includes('/auth/csrf-token')) {
    const token = await ensureCsrfToken();
    if (token) {
      config.headers = config.headers || {};
      config.headers['X-CSRF-Token'] = token;
    }
  }
  return config;
});

// ── Token Refresh & CSRF Retry Interceptor ────────────────────────────────────
let isRefreshing = false;
let failedQueue = [];

const processQueue = (error) => {
  failedQueue.forEach((p) => (error ? p.reject(error) : p.resolve()));
  failedQueue = [];
};

api.interceptors.response.use(
  (res) => {
    if (res.data?.csrfToken) {
      setCachedCsrfToken(res.data.csrfToken);
    }
    return res;
  },
  async (error) => {
    const original = error.config;
    if (!original) return Promise.reject(error);

    // Retry once with a fresh CSRF token if CSRF validation failed
    if (
      error.response?.status === 403 &&
      error.response?.data?.code === 'CSRF_INVALID' &&
      !original._csrfRetry
    ) {
      original._csrfRetry = true;
      try {
        const freshToken = await ensureCsrfToken(true);
        if (freshToken) {
          original.headers = original.headers || {};
          original.headers['X-CSRF-Token'] = freshToken;
        }
        return api(original);
      } catch (csrfErr) {
        return Promise.reject(csrfErr);
      }
    }

    // If 401 with TOKEN_EXPIRED code and not already retrying
    if (
      error.response?.status === 401 &&
      error.response?.data?.code === 'TOKEN_EXPIRED' &&
      !original._retry &&
      !original.url?.includes('/auth/refresh') &&
      !original.url?.includes('/auth/login')
    ) {
      if (isRefreshing) {
        return new Promise((resolve, reject) => {
          failedQueue.push({ resolve, reject });
        })
          .then(() => api(original))
          .catch((err) => Promise.reject(err));
      }

      original._retry = true;
      isRefreshing = true;

      try {
        await api.post('/auth/refresh');
        processQueue(null);
        return api(original);
      } catch (refreshErr) {
        processQueue(refreshErr);
        clearCachedCsrfToken();
        window.location.href = '/login';
        return Promise.reject(refreshErr);
      } finally {
        isRefreshing = false;
      }
    }

    return Promise.reject(error);
  }
);

export default api;
