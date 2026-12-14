'use strict';

const http = require('http');
const https = require('https');
const {
  MAX_VAULT_RESPONSE_BYTES,
  REQUEST_TIMEOUT_MS,
  validateHttpUrl
} = require('./security');

const USER_AGENT = 'BitwardEntry/1.0.0';
const BITWARDEN_CLIENT_NAME = 'desktop';
const BITWARDEN_CLIENT_VERSION = '2026.2.0';
const MAX_REDIRECTS = 3;

function getDeviceTypeCode(platform = process.platform) {
  if (platform === 'darwin') return '6'; // macOSDesktop
  if (platform === 'win32') return '7';  // WindowsDesktop
  return '8';                             // LinuxDesktop
}

function buildBitwardenHeaders(platform = process.platform, extra = {}) {
  return {
    'Bitwarden-Client-Name': BITWARDEN_CLIENT_NAME,
    'Bitwarden-Client-Version': BITWARDEN_CLIENT_VERSION,
    'Device-Type': getDeviceTypeCode(platform),
    ...extra
  };
}

function getBrowserFetch(options = {}) {
  if (typeof options.fetchImpl === 'function') return options.fetchImpl;
  if (typeof window !== 'undefined' && typeof window.fetch === 'function') {
    return window.fetch.bind(window);
  }
  if (typeof globalThis !== 'undefined' && typeof globalThis.fetch === 'function') {
    return globalThis.fetch.bind(globalThis);
  }
  return null;
}

function shouldBypassProxy(hostname, noProxyValue) {
  const raw = String(noProxyValue || '').trim();
  if (!raw) return false;
  if (raw === '*') return true;
  const host = String(hostname || '').toLowerCase();
  const entries = raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  for (const entry of entries) {
    const rule = entry.split(':')[0];
    if (!rule) continue;
    if (rule === host) return true;
    if (rule.startsWith('.') && host.endsWith(rule)) return true;
    if (!rule.startsWith('.') && host.endsWith(`.${rule}`)) return true;
  }
  return false;
}

function getEnvProxyForUrl(parsedUrl, env = process.env) {
  const noProxy = env.NO_PROXY || env.no_proxy || '';
  if (shouldBypassProxy(parsedUrl.hostname, noProxy)) {
    return null;
  }
  const rawProxy = parsedUrl.protocol === 'https:'
    ? (env.HTTPS_PROXY || env.https_proxy || env.ALL_PROXY || env.all_proxy || '')
    : (env.HTTP_PROXY || env.http_proxy || env.ALL_PROXY || env.all_proxy || '');

  const trimmed = String(rawProxy || '').trim();
  if (!trimmed) return null;
  try {
    const proxyUrl = new URL(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `http://${trimmed}`);
    if (proxyUrl.protocol !== 'http:' && proxyUrl.protocol !== 'https:') return null;
    return proxyUrl;
  } catch (_) {
    return null;
  }
}

function proxyAuthHeader(proxyUrl) {
  if (!proxyUrl || (!proxyUrl.username && !proxyUrl.password)) return null;
  const user = decodeURIComponent(proxyUrl.username || '');
  const pass = decodeURIComponent(proxyUrl.password || '');
  return `Basic ${Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')}`;
}

/**
 * 优先走浏览器 fetch 以自动继承 macOS / Windows 系统代理与 uTools 代理；
 * 若遇到 CORS 或网络层拦截，返回 retryWithNode=true 交由 Node http/https 兜底。
 */
async function requestJsonViaFetch(url, options = {}) {
  const fetchImpl = getBrowserFetch(options);
  if (!fetchImpl) return null;

  const maxBytes = options.maxBytes || MAX_VAULT_RESPONSE_BYTES;
  const timeoutMs = options.timeoutMs || REQUEST_TIMEOUT_MS;
  const externalSignal = options.signal || null;

  if (externalSignal && externalSignal.aborted) {
    return { ok: false, aborted: true, message: '请求已取消' };
  }

  const localController = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => localController.abort();
  if (externalSignal) {
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    localController.abort();
  }, timeoutMs);

  try {
    const response = await fetchImpl(url, {
      method: options.method || 'GET',
      headers: options.headers || {},
      body: options.body,
      credentials: 'omit',
      redirect: 'follow',
      signal: localController.signal
    });

    const contentLength = Number(response.headers && response.headers.get ? response.headers.get('content-length') : NaN);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      return { ok: false, status: response.status, message: '服务端返回数据体积超出安全上限' };
    }

    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      return { ok: false, status: response.status, message: '服务端返回数据体积超出安全上限' };
    }

    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch (_) {
        data = { rawText: text.slice(0, 500) };
      }
    }

    return {
      ok: response.ok,
      status: response.status,
      data
    };
  } catch (error) {
    if (externalSignal && externalSignal.aborted) {
      return { ok: false, aborted: true, message: '请求已取消' };
    }
    if (timedOut) {
      return { ok: false, message: '请求超时，请检查网络或代理设置' };
    }
    return {
      ok: false,
      retryWithNode: true,
      message: (error && error.message) || '网络请求失败'
    };
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

function requestJsonOnceNode(url, options = {}) {
  const maxBytes = options.maxBytes || MAX_VAULT_RESPONSE_BYTES;
  const timeoutMs = options.timeoutMs || REQUEST_TIMEOUT_MS;
  const signal = options.signal || null;
  const allowHttp = Boolean(options.allowHttp);

  return new Promise((resolve) => {
    if (signal && signal.aborted) {
      resolve({ ok: false, aborted: true, message: '请求已取消' });
      return;
    }

    const checked = validateHttpUrl(url, { allowHttp });
    if (!checked.ok) {
      resolve({ ok: false, message: checked.message });
      return;
    }

    let settled = false;
    let activeReq = null;
    let proxyReq = null;
    let tunnelSocket = null;
    let timer = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const destroyAll = () => {
      if (activeReq) activeReq.destroy();
      if (proxyReq) proxyReq.destroy();
      if (tunnelSocket) tunnelSocket.destroy();
    };

    const finish = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const onAbort = () => {
      destroyAll();
      finish({ ok: false, aborted: true, message: '请求已取消' });
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    timer = setTimeout(() => {
      destroyAll();
      finish({ ok: false, message: '请求超时，请检查网络或代理设置' });
    }, timeoutMs);

    const parsed = checked.parsed;
    const method = options.method || 'GET';
    const bodyBuf = options.body !== undefined && options.body !== null
      ? Buffer.from(String(options.body), 'utf8')
      : null;

    const headers = {
      'User-Agent': USER_AGENT,
      ...(options.headers || {})
    };
    if (bodyBuf) {
      headers['Content-Length'] = String(bodyBuf.length);
    }

    const handleResponse = (res) => {
      const status = res.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        res.resume();
        try {
          const nextUrl = new URL(res.headers.location, checked.url).href;
          finish({ ok: false, redirect: nextUrl, status });
        } catch (_) {
          finish({ ok: false, status, message: '服务端返回无效重定向地址' });
        }
        return;
      }

      const contentLength = Number(res.headers['content-length']);
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        res.destroy();
        destroyAll();
        finish({ ok: false, status, message: '服务端返回数据体积超出安全上限' });
        return;
      }

      const chunks = [];
      let total = 0;
      res.on('data', (chunk) => {
        total += chunk.length;
        if (total > maxBytes) {
          res.destroy();
          destroyAll();
          finish({ ok: false, status, message: '服务端返回数据体积超出安全上限' });
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        const text = Buffer.concat(chunks, total).toString('utf8');
        let data = null;
        if (text) {
          try {
            data = JSON.parse(text);
          } catch (_) {
            data = { rawText: text.slice(0, 500) };
          }
        }
        finish({
          ok: status >= 200 && status < 300,
          status,
          data
        });
      });
      res.on('error', (err) => {
        finish({ ok: false, message: (err && err.message) || '读取响应失败' });
      });
    };

    const proxy = getEnvProxyForUrl(parsed);

    if (proxy && parsed.protocol === 'https:') {
      const targetPort = Number(parsed.port) || 443;
      const authority = `${parsed.hostname}:${targetPort}`;
      const connectHeaders = {
        Host: authority,
        'Proxy-Connection': 'Keep-Alive'
      };
      const auth = proxyAuthHeader(proxy);
      if (auth) connectHeaders['Proxy-Authorization'] = auth;

      const proxyClient = proxy.protocol === 'https:' ? https : http;
      proxyReq = proxyClient.request({
        host: proxy.hostname,
        port: Number(proxy.port) || (proxy.protocol === 'https:' ? 443 : 80),
        method: 'CONNECT',
        path: authority,
        headers: connectHeaders
      });

      proxyReq.on('connect', (proxyRes, socket) => {
        if (settled) {
          socket.destroy();
          return;
        }
        if (proxyRes.statusCode !== 200) {
          socket.destroy();
          finish({ ok: false, message: `代理连接失败（状态码 ${proxyRes.statusCode || 0}）` });
          return;
        }
        tunnelSocket = socket;
        activeReq = https.request(
          {
            hostname: parsed.hostname,
            port: targetPort,
            servername: parsed.hostname,
            method,
            path: `${parsed.pathname}${parsed.search}`,
            headers: { ...headers, Connection: 'close' },
            socket,
            agent: false
          },
          handleResponse
        );
        activeReq.on('error', (err) => {
          finish({ ok: false, message: (err && err.message) || 'HTTPS 请求失败' });
        });
        if (bodyBuf) activeReq.write(bodyBuf);
        activeReq.end();
      });

      proxyReq.on('error', (err) => {
        finish({ ok: false, message: (err && err.message) || '代理连接失败' });
      });
      proxyReq.end();
      return;
    }

    if (proxy && parsed.protocol === 'http:') {
      const proxyClient = proxy.protocol === 'https:' ? https : http;
      const reqHeaders = { ...headers, Host: parsed.host };
      const auth = proxyAuthHeader(proxy);
      if (auth) reqHeaders['Proxy-Authorization'] = auth;

      activeReq = proxyClient.request(
        {
          host: proxy.hostname,
          port: Number(proxy.port) || (proxy.protocol === 'https:' ? 443 : 80),
          method,
          path: checked.url,
          headers: reqHeaders
        },
        handleResponse
      );
    } else {
      const client = parsed.protocol === 'https:' ? https : http;
      activeReq = client.request(
        {
          hostname: parsed.hostname,
          port: parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80),
          method,
          path: `${parsed.pathname}${parsed.search}`,
          headers
        },
        handleResponse
      );
    }

    activeReq.on('error', (err) => {
      finish({ ok: false, message: (err && err.message) || '网络请求失败' });
    });
    if (bodyBuf) activeReq.write(bodyBuf);
    activeReq.end();
  });
}

async function requestJson(url, options = {}) {
  if (!options.forceNode) {
    const viaFetch = await requestJsonViaFetch(url, options);
    if (viaFetch && !viaFetch.retryWithNode) {
      return viaFetch;
    }
  }

  let initialOrigin = '';
  try {
    initialOrigin = new URL(url).origin;
  } catch (_) {}

  let currentUrl = url;
  for (let i = 0; i <= MAX_REDIRECTS; i += 1) {
    const res = await requestJsonOnceNode(currentUrl, options);
    if (res.redirect) {
      let nextOrigin = '';
      try {
        nextOrigin = new URL(res.redirect).origin;
      } catch (_) {
        return { ok: false, status: res.status, message: '服务端返回无效重定向地址' };
      }
      if (initialOrigin && nextOrigin !== initialOrigin) {
        return { ok: false, status: res.status, message: '已拦截跨源重定向请求' };
      }
      currentUrl = res.redirect;
      continue;
    }
    return res;
  }
  return { ok: false, message: '服务端重定向次数过多' };
}

function extractApiError(res, fallback) {
  if (!res) return fallback;
  if (res.aborted) return '请求已取消';
  const data = res.data || {};
  const detail =
    data.error_description ||
    data.ErrorModel?.Message ||
    data.message ||
    data.error ||
    res.message;

  if (res.status === 401) {
    return 'API 密钥无效或已失效，请检查 client_id 和 client_secret';
  }
  if (res.status === 400 && /invalid_client|client_secret|client_id/i.test(String(detail || ''))) {
    return 'client_id 或 client_secret 不正确，请核对后重试';
  }
  if (res.status === 429) {
    return '请求过于频繁，请稍后再试';
  }
  return detail ? `${fallback}：${detail}` : `${fallback}（状态码 ${res.status || '未知'}）`;
}

function createApiError(res, fallback) {
  const err = new Error(extractApiError(res, fallback));
  err.status = res && res.status ? Number(res.status) : 0;
  return err;
}

async function prelogin(serverConfig, email, options = {}) {
  const url = `${serverConfig.identityBase}/accounts/prelogin`;
  const res = await requestJson(url, {
    ...options,
    allowHttp: serverConfig.allowInsecureLocalHttp,
    method: 'POST',
    headers: buildBitwardenHeaders(options.platform, {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    }),
    body: JSON.stringify({ email })
  });

  if (!res.ok || !res.data) {
    throw createApiError(res, '获取账户加密参数失败');
  }

  return {
    kdf: Number(res.data.kdf ?? res.data.Kdf ?? 0),
    kdfIterations: Number(res.data.kdfIterations ?? res.data.KdfIterations ?? 600000),
    kdfMemory: res.data.kdfMemory ?? res.data.KdfMemory ?? null,
    kdfParallelism: res.data.kdfParallelism ?? res.data.KdfParallelism ?? null
  };
}

async function loginWithApiKey(serverConfig, credentials, options = {}) {
  const url = `${serverConfig.identityBase}/connect/token`;
  const form = new URLSearchParams({
    grant_type: 'client_credentials',
    scope: 'api',
    client_id: credentials.clientId,
    client_secret: credentials.clientSecret,
    deviceType: getDeviceTypeCode(options.platform),
    deviceIdentifier: credentials.deviceIdentifier,
    deviceName: 'BitwardEntry'
  });

  const res = await requestJson(url, {
    ...options,
    allowHttp: serverConfig.allowInsecureLocalHttp,
    method: 'POST',
    headers: buildBitwardenHeaders(options.platform, {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json'
    }),
    body: form.toString()
  });

  if (!res.ok || !res.data || !res.data.access_token) {
    throw createApiError(res, 'API Key 认证失败');
  }

  const expiresIn = Number(res.data.expires_in || 3600);
  return {
    accessToken: String(res.data.access_token),
    expiresAt: Date.now() + Math.max(60, expiresIn - 60) * 1000
  };
}

async function syncVault(serverConfig, accessToken, options = {}) {
  const url = `${serverConfig.apiBase}/sync?excludeDomains=true`;
  const res = await requestJson(url, {
    ...options,
    allowHttp: serverConfig.allowInsecureLocalHttp,
    method: 'GET',
    headers: buildBitwardenHeaders(options.platform, {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json'
    })
  });

  if (!res.ok || !res.data || typeof res.data !== 'object') {
    throw createApiError(res, '同步密码库失败');
  }

  return res.data;
}

module.exports = {
  USER_AGENT,
  BITWARDEN_CLIENT_NAME,
  BITWARDEN_CLIENT_VERSION,
  getDeviceTypeCode,
  buildBitwardenHeaders,
  shouldBypassProxy,
  getEnvProxyForUrl,
  requestJson,
  prelogin,
  loginWithApiKey,
  syncVault
};
