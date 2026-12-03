const axios = require('axios');

const DEFAULT_BANANA_API_URL = 'https://marcconrad.com/uob/banana/';
const RETRYABLE_ERROR_CODES = new Set([
  'ECONNABORTED',
  'ETIMEDOUT',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ERR_NETWORK',
]);

class BananaApiError extends Error {
  constructor(message, { statusCode = 502, code = 'BANANA_API_ERROR', retryable = false } = {}) {
    super(message);
    this.name = 'BananaApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.retryable = retryable;
  }
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const resolveBananaEndpoints = (rawUrl) => {
  let clean = (rawUrl || DEFAULT_BANANA_API_URL).trim();
  clean = clean.replace(/\/+$/, '');

  if (!clean.includes('api.php')) {
    clean = `${clean}/api.php`;
  }
  if (!clean.includes('out=')) {
    clean = clean.includes('?') ? `${clean}&out=json` : `${clean}?out=json`;
  }

  const parsed = new URL(clean);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new BananaApiError('Invalid Banana API URL protocol', {
      statusCode: 500,
      code: 'BANANA_API_CONFIG_ERROR',
      retryable: false,
    });
  }

  const endpoints = [clean];
  if (clean.startsWith('https://')) {
    endpoints.push(clean.replace('https://', 'http://'));
  } else if (clean.startsWith('http://')) {
    endpoints.push(clean.replace('http://', 'https://'));
  }
  return endpoints;
};

const parseAndValidateBananaResponse = (rawData) => {
  let data = rawData;

  if (typeof data === 'string') {
    const trimmed = data.trim();
    if (!trimmed) {
      throw new BananaApiError('Empty response from Banana API', {
        statusCode: 502,
        code: 'BANANA_API_INVALID_RESPONSE',
        retryable: true,
      });
    }
    try {
      data = JSON.parse(trimmed);
    } catch {
      throw new BananaApiError('Malformed JSON response from Banana API', {
        statusCode: 502,
        code: 'BANANA_API_MALFORMED_JSON',
        retryable: false,
      });
    }
  }

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new BananaApiError('Unexpected response structure from Banana API', {
      statusCode: 502,
      code: 'BANANA_API_INVALID_STRUCTURE',
      retryable: false,
    });
  }

  if (typeof data.question !== 'string' || !data.question.trim()) {
    throw new BananaApiError('Missing or invalid question URL from Banana API', {
      statusCode: 502,
      code: 'BANANA_API_MISSING_QUESTION',
      retryable: false,
    });
  }

  let questionUrl;
  try {
    questionUrl = new URL(data.question.trim());
  } catch {
    throw new BananaApiError('Question field from Banana API is not a valid URL', {
      statusCode: 502,
      code: 'BANANA_API_INVALID_QUESTION_URL',
      retryable: false,
    });
  }

  if (questionUrl.protocol !== 'http:' && questionUrl.protocol !== 'https:') {
    throw new BananaApiError('Question URL must use HTTP or HTTPS', {
      statusCode: 502,
      code: 'BANANA_API_INVALID_QUESTION_PROTOCOL',
      retryable: false,
    });
  }

  let solutionInt = null;
  if (typeof data.solution === 'number') {
    if (Number.isInteger(data.solution) && data.solution >= 0 && data.solution <= 9) {
      solutionInt = data.solution;
    }
  } else if (typeof data.solution === 'string' && /^[0-9]$/.test(data.solution.trim())) {
    solutionInt = parseInt(data.solution.trim(), 10);
  }

  if (solutionInt === null) {
    throw new BananaApiError('Invalid or out-of-range solution from Banana API', {
      statusCode: 502,
      code: 'BANANA_API_INVALID_SOLUTION',
      retryable: false,
    });
  }

  return {
    question: questionUrl.toString(),
    solution: solutionInt,
  };
};

const classifyAxiosError = (err) => {
  if (err instanceof BananaApiError) {
    return err;
  }

  const status = err.response?.status;
  if (status) {
    if (status === 408 || status === 429 || (status >= 500 && status <= 599)) {
      return new BananaApiError(`Banana API upstream error (HTTP ${status})`, {
        statusCode: status === 504 ? 504 : 502,
        code: `BANANA_API_HTTP_${status}`,
        retryable: true,
      });
    }
    return new BananaApiError(`Banana API rejected request (HTTP ${status})`, {
      statusCode: 502,
      code: `BANANA_API_HTTP_${status}`,
      retryable: false,
    });
  }

  const isTimeout = err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT';
  const retryable = Boolean(err.code && RETRYABLE_ERROR_CODES.has(err.code));

  return new BananaApiError(
    isTimeout
      ? 'External Banana API timed out, please try again'
      : `Failed to reach Banana API: ${err.message || 'network error'}`,
    {
      statusCode: isTimeout ? 504 : 502,
      code: isTimeout ? 'BANANA_API_TIMEOUT' : 'BANANA_API_NETWORK_ERROR',
      retryable,
    }
  );
};

/**
 * Fetches and validates a puzzle from the Banana API with exponential backoff retries
 * for transient network/5xx/429 failures, while failing fast on non-recoverable errors.
 */
const fetchBananaPuzzle = async ({
  httpClient = axios,
  sleep = defaultSleep,
  apiUrl = process.env.BANANA_API_URL || DEFAULT_BANANA_API_URL,
  maxRetries = parseInt(process.env.BANANA_API_MAX_RETRIES, 10) || 2,
  timeoutMs = parseInt(process.env.BANANA_API_TIMEOUT_MS, 10) || 8000,
  baseDelayMs = 250,
} = {}) => {
  const endpoints = resolveBananaEndpoints(apiUrl);
  let lastError = null;

  for (const url of endpoints) {
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      try {
        const response = await httpClient.get(url, {
          timeout: timeoutMs,
          headers: {
            Accept: 'application/json, text/plain, */*',
            'User-Agent': 'BananaGame/1.0',
          },
        });

        return parseAndValidateBananaResponse(response?.data);
      } catch (rawErr) {
        const classified = classifyAxiosError(rawErr);
        lastError = classified;

        // Do not retry non-recoverable errors (e.g., 4xx client errors or malformed JSON/schema)
        if (!classified.retryable) {
          if (classified.code?.startsWith('BANANA_API_MALFORMED') ||
              classified.code?.startsWith('BANANA_API_INVALID') ||
              classified.code?.startsWith('BANANA_API_MISSING')) {
            throw classified;
          }
          break;
        }

        if (attempt < maxRetries) {
          const backoffMs = Math.min(2000, baseDelayMs * Math.pow(2, attempt));
          await sleep(backoffMs);
        }
      }
    }
  }

  throw (
    lastError ||
    new BananaApiError('Failed to fetch valid puzzle from Banana API', {
      statusCode: 502,
      code: 'BANANA_API_UNAVAILABLE',
      retryable: false,
    })
  );
};

const fetchBananaImageAsDataUri = async (
  imageUrl,
  { httpClient = axios, timeoutMs = 6000, maxBytes = 5 * 1024 * 1024 } = {}
) => {
  try {
    const parsed = new URL(imageUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }

    const imgRes = await httpClient.get(imageUrl, {
      responseType: 'arraybuffer',
      timeout: timeoutMs,
      headers: { 'User-Agent': 'BananaGame/1.0' },
    });

    const contentType = String(imgRes.headers?.['content-type'] || 'image/png').split(';')[0].trim();
    if (!contentType.startsWith('image/')) {
      return null;
    }

    const buffer = Buffer.from(imgRes.data);
    if (buffer.length === 0 || buffer.length > maxBytes) {
      return null;
    }

    return `data:${contentType};base64,${buffer.toString('base64')}`;
  } catch {
    return null;
  }
};

module.exports = {
  BananaApiError,
  resolveBananaEndpoints,
  parseAndValidateBananaResponse,
  classifyAxiosError,
  fetchBananaPuzzle,
  fetchBananaImageAsDataUri,
};

