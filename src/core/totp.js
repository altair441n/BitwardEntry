'use strict';

const crypto = require('crypto');

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEAM_ALPHABET = '23456789BCDFGHJKMNPQRTVWXY';

function decodeBase32(input) {
  const cleaned = String(input || '')
    .toUpperCase()
    .replace(/[\s=-]+/g, '');
  if (!cleaned) {
    throw new Error('TOTP 密钥为空');
  }

  let bits = 0;
  let value = 0;
  const output = [];

  for (let i = 0; i < cleaned.length; i += 1) {
    const idx = BASE32_ALPHABET.indexOf(cleaned[i]);
    if (idx === -1) {
      throw new Error('TOTP Base32 密钥包含非法字符');
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      output.push((value >>> bits) & 0xff);
    }
  }

  return Buffer.from(output);
}

function parseTotpInput(rawInput) {
  const raw = String(rawInput || '').trim();
  if (!raw) return null;

  if (/^steam:\/\//i.test(raw)) {
    const secret = raw.slice(8).trim();
    return {
      secret,
      digits: 5,
      period: 30,
      algorithm: 'sha1',
      isSteam: true
    };
  }

  if (/^otpauth:\/\//i.test(raw)) {
    let parsed;
    try {
      parsed = new URL(raw);
    } catch (_) {
      throw new Error('无法解析 otpauth URI');
    }
    const params = parsed.searchParams;
    const secret = params.get('secret') || '';
    const digits = Number(params.get('digits') || 6);
    const period = Number(params.get('period') || 30);
    const algoRaw = String(params.get('algorithm') || 'SHA1').toLowerCase();
    const algorithm = algoRaw === 'sha256' || algoRaw === 'sha512' ? algoRaw : 'sha1';
    const encoder = String(params.get('encoder') || '').toLowerCase();

    return {
      secret,
      digits: encoder === 'steam' ? 5 : (Number.isInteger(digits) && digits >= 4 && digits <= 10 ? digits : 6),
      period: Number.isInteger(period) && period > 0 && period <= 300 ? period : 30,
      algorithm,
      isSteam: encoder === 'steam'
    };
  }

  return {
    secret: raw,
    digits: 6,
    period: 30,
    algorithm: 'sha1',
    isSteam: false
  };
}

function generateTotp(rawInput, nowMs = Date.now()) {
  const config = parseTotpInput(rawInput);
  if (!config) return null;

  const key = decodeBase32(config.secret);
  const epochSeconds = Math.floor(nowMs / 1000);
  const counter = Math.floor(epochSeconds / config.period);
  const remaining = config.period - (epochSeconds % config.period);

  const counterBuf = Buffer.alloc(8);
  const high = Math.floor(counter / 0x100000000);
  const low = counter >>> 0;
  counterBuf.writeUInt32BE(high, 0);
  counterBuf.writeUInt32BE(low, 4);

  const hmac = crypto.createHmac(config.algorithm, key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  let binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  let code;
  if (config.isSteam) {
    let chars = '';
    for (let i = 0; i < 5; i += 1) {
      chars += STEAM_ALPHABET[binary % STEAM_ALPHABET.length];
      binary = Math.floor(binary / STEAM_ALPHABET.length);
    }
    code = chars;
  } else {
    const mod = 10 ** config.digits;
    code = String(binary % mod).padStart(config.digits, '0');
  }

  return {
    code,
    period: config.period,
    remaining,
    digits: config.digits,
    isSteam: config.isSteam
  };
}

module.exports = {
  decodeBase32,
  parseTotpInput,
  generateTotp
};
