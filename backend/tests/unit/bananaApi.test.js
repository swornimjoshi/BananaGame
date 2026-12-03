const test = require('node:test');
const assert = require('node:assert/strict');

const {
  BananaApiError,
  parseAndValidateBananaResponse,
  fetchBananaPuzzle,
} = require('../../services/bananaApi.service');

test('BananaAPI: accepts valid JSON and stringified JSON responses', () => {
  const res1 = parseAndValidateBananaResponse({
    question: 'https://www.sanfoh.com/uob/banana/data/t123.png',
    solution: 7,
  });
  assert.equal(res1.solution, 7);
  assert.equal(res1.question, 'https://www.sanfoh.com/uob/banana/data/t123.png');

  const res2 = parseAndValidateBananaResponse('{"question":"https://example.com/q.png","solution":"0"}');
  assert.equal(res2.solution, 0);
});

test('BananaAPI: rejects malformed, invalid protocol, and out-of-range solution payloads', () => {
  assert.throws(() => parseAndValidateBananaResponse('not-json{'), BananaApiError);
  assert.throws(() => parseAndValidateBananaResponse([1, 2, 3]), BananaApiError);
  assert.throws(() => parseAndValidateBananaResponse({ solution: 5 }), /question/i);
  assert.throws(
    () => parseAndValidateBananaResponse({ question: 'javascript:alert(1)', solution: 5 }),
    /HTTP or HTTPS/i
  );
  assert.throws(
    () => parseAndValidateBananaResponse({ question: 'https://example.com/q.png', solution: 12 }),
    /solution/i
  );
  assert.throws(
    () => parseAndValidateBananaResponse({ question: 'https://example.com/q.png', solution: 3.5 }),
    /solution/i
  );
  assert.throws(
    () => parseAndValidateBananaResponse({ question: 'https://example.com/q.png', solution: true }),
    /solution/i
  );
});

test('BananaAPI: retries transient 5xx/network failures with exponential backoff', async () => {
  let calls = 0;
  const delays = [];
  const fakeHttp = {
    get: async () => {
      calls += 1;
      if (calls === 1) {
        const err = new Error('timeout');
        err.code = 'ETIMEDOUT';
        throw err;
      }
      if (calls === 2) {
        const err = new Error('upstream 503');
        err.response = { status: 503 };
        throw err;
      }
      return { data: { question: 'https://example.com/p.png', solution: 4 } };
    },
  };

  const result = await fetchBananaPuzzle({
    httpClient: fakeHttp,
    sleep: async (ms) => delays.push(ms),
    apiUrl: 'https://marcconrad.com/uob/banana/',
    maxRetries: 2,
    baseDelayMs: 100,
  });

  assert.equal(calls, 3);
  assert.deepEqual(delays, [100, 200]);
  assert.equal(result.solution, 4);
});

test('BananaAPI: does not retry non-recoverable 400/404 or malformed schema errors unnecessarily', async () => {
  let badRequestCalls = 0;
  const badHttp = {
    get: async () => {
      badRequestCalls += 1;
      const err = new Error('Bad request');
      err.response = { status: 400 };
      throw err;
    },
  };

  await assert.rejects(
    () =>
      fetchBananaPuzzle({
        httpClient: badHttp,
        sleep: async () => {},
        apiUrl: 'https://marcconrad.com/uob/banana/',
        maxRetries: 3,
      }),
    /HTTP 400/i
  );
  // Tried primary endpoint once and fallback endpoint once, without retry loops
  assert.equal(badRequestCalls, 2);

  let malformedCalls = 0;
  const malformedHttp = {
    get: async () => {
      malformedCalls += 1;
      return { data: { question: 'https://example.com/q.png', solution: 99 } };
    },
  };

  await assert.rejects(
    () =>
      fetchBananaPuzzle({
        httpClient: malformedHttp,
        sleep: async () => {},
        apiUrl: 'https://marcconrad.com/uob/banana/',
        maxRetries: 3,
      }),
    /solution/i
  );
  assert.equal(malformedCalls, 1);
});

