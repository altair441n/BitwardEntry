'use strict';

const crypto = require('crypto');
const { argon2id } = require('hash-wasm');

const KDF_TYPE_PBKDF2 = 0;
const KDF_TYPE_ARGON2ID = 1;

const ENC_TYPE_AES_CBC_256_B64 = 0;
const ENC_TYPE_AES_CBC_256_HMAC_SHA256_B64 = 2;
const ENC_TYPE_RSA_2048_OAEP_SHA256_B64 = 3;
const ENC_TYPE_RSA_2048_OAEP_SHA1_B64 = 4;
const ENC_TYPE_RSA_2048_OAEP_SHA256_HMAC_SHA256_B64 = 5;
const ENC_TYPE_RSA_2048_OAEP_SHA1_HMAC_SHA256_B64 = 6;

const LOCAL_WRAP_AAD = Buffer.from('BitwardEntry:apiKey:v1', 'utf8');
const PIN_WRAP_AAD = Buffer.from('BitwardEntry:pinSession:v1', 'utf8');
const DEFAULT_LOCAL_WRAP_ITERATIONS = 310000;

function pbkdf2Async(password, salt, iterations, keylen, digest = 'sha256') {
  return new Promise((resolve, reject) => {
    crypto.pbkdf2(password, salt, iterations, keylen, digest, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

function hkdfExpandSha256(prk, info, outputByteSize) {
  const hashLen = 32;
  const infoBuf = Buffer.isBuffer(info) ? info : Buffer.from(info, 'utf8');
  const blocks = Math.ceil(outputByteSize / hashLen);
  if (blocks > 255) {
    throw new Error('HKDF output length exceeded');
  }
  const okm = Buffer.alloc(blocks * hashLen);
  let prev = Buffer.alloc(0);
  for (let i = 0; i < blocks; i += 1) {
    const hmac = crypto.createHmac('sha256', prk);
    hmac.update(prev);
    hmac.update(infoBuf);
    hmac.update(Buffer.from([i + 1]));
    prev = hmac.digest();
    prev.copy(okm, i * hashLen);
  }
  return okm.subarray(0, outputByteSize);
}

/**
 * 依据 Bitwarden 规范派生 32 字节 Master Key。
 * - kdf=0: PBKDF2-SHA256(password, lowercase(email), iterations, 32)
 * - kdf=1: Argon2id(password, SHA256(lowercase(email)), iterations, memory*1024 KiB, parallelism, 32)
 */
async function deriveMasterKey(masterPassword, email, kdfConfig = {}) {
  if (typeof masterPassword !== 'string' || !masterPassword) {
    throw new Error('主密码不能为空');
  }
  const normalizedEmail = String(email || '').trim().toLowerCase();
  if (!normalizedEmail) {
    throw new Error('邮箱不能为空');
  }

  const kdfType = Number(kdfConfig.kdf ?? kdfConfig.type ?? KDF_TYPE_PBKDF2);
  const iterations = Number(kdfConfig.kdfIterations ?? kdfConfig.iterations ?? 600000);

  if (kdfType === KDF_TYPE_PBKDF2) {
    if (!Number.isInteger(iterations) || iterations < 5000 || iterations > 5000000) {
      throw new Error(`PBKDF2 迭代次数超出安全范围: ${iterations}`);
    }
    return pbkdf2Async(
      Buffer.from(masterPassword, 'utf8'),
      Buffer.from(normalizedEmail, 'utf8'),
      iterations,
      32,
      'sha256'
    );
  }

  if (kdfType === KDF_TYPE_ARGON2ID) {
    const memoryMiB = Number(kdfConfig.kdfMemory ?? kdfConfig.memory ?? 64);
    const parallelism = Number(kdfConfig.kdfParallelism ?? kdfConfig.parallelism ?? 4);
    if (!Number.isInteger(iterations) || iterations < 1 || iterations > 20) {
      throw new Error(`Argon2id 迭代次数超出范围: ${iterations}`);
    }
    if (!Number.isInteger(memoryMiB) || memoryMiB < 16 || memoryMiB > 1024) {
      throw new Error(`Argon2id 内存参数超出范围: ${memoryMiB} MiB`);
    }
    if (!Number.isInteger(parallelism) || parallelism < 1 || parallelism > 16) {
      throw new Error(`Argon2id 并行度超出范围: ${parallelism}`);
    }

    const salt = crypto.createHash('sha256').update(normalizedEmail, 'utf8').digest();
    const raw = await argon2id({
      password: masterPassword,
      salt,
      parallelism,
      iterations,
      memorySize: memoryMiB * 1024,
      hashLength: 32,
      outputType: 'binary'
    });
    return Buffer.from(raw);
  }

  throw new Error(`暂不支持的 KDF 算法类型: ${kdfType}`);
}

/**
 * 将 32 字节 Master Key 通过 HKDF-Expand(SHA256) 扩展为 32 字节加密密钥 + 32 字节 MAC 密钥。
 */
function stretchMasterKey(masterKey) {
  if (!Buffer.isBuffer(masterKey) || masterKey.length !== 32) {
    throw new Error('Master Key 必须为 32 字节');
  }
  return {
    encKey: hkdfExpandSha256(masterKey, 'enc', 32),
    macKey: hkdfExpandSha256(masterKey, 'mac', 32)
  };
}

function splitSymmetricKey(rawKeyBuffer) {
  if (!Buffer.isBuffer(rawKeyBuffer)) {
    throw new Error('对称密钥格式无效');
  }
  if (rawKeyBuffer.length === 64) {
    return {
      encKey: Buffer.from(rawKeyBuffer.subarray(0, 32)),
      macKey: Buffer.from(rawKeyBuffer.subarray(32, 64))
    };
  }
  if (rawKeyBuffer.length === 32) {
    return {
      encKey: Buffer.from(rawKeyBuffer),
      macKey: null
    };
  }
  throw new Error(`对称密钥长度异常: ${rawKeyBuffer.length}`);
}

function parseCipherString(cipherString) {
  if (typeof cipherString !== 'string' || !cipherString) {
    return null;
  }
  const dotIdx = cipherString.indexOf('.');
  let encType;
  let body;
  if (dotIdx === -1) {
    encType = ENC_TYPE_AES_CBC_256_B64;
    body = cipherString;
  } else {
    encType = Number(cipherString.slice(0, dotIdx));
    body = cipherString.slice(dotIdx + 1);
  }
  if (!Number.isInteger(encType)) {
    throw new Error('密文类型标识无效');
  }
  const parts = body.split('|');

  if (encType === ENC_TYPE_AES_CBC_256_B64) {
    if (parts.length !== 2) throw new Error('Type 0 密文分段数量无效');
    return {
      encType,
      iv: Buffer.from(parts[0], 'base64'),
      ct: Buffer.from(parts[1], 'base64'),
      mac: null
    };
  }

  if (encType === ENC_TYPE_AES_CBC_256_HMAC_SHA256_B64) {
    if (parts.length !== 3) throw new Error('Type 2 密文分段数量无效');
    return {
      encType,
      iv: Buffer.from(parts[0], 'base64'),
      ct: Buffer.from(parts[1], 'base64'),
      mac: Buffer.from(parts[2], 'base64')
    };
  }

  if (
    encType === ENC_TYPE_RSA_2048_OAEP_SHA256_B64 ||
    encType === ENC_TYPE_RSA_2048_OAEP_SHA1_B64 ||
    encType === ENC_TYPE_RSA_2048_OAEP_SHA256_HMAC_SHA256_B64 ||
    encType === ENC_TYPE_RSA_2048_OAEP_SHA1_HMAC_SHA256_B64
  ) {
    return {
      encType,
      iv: null,
      ct: Buffer.from(parts[0], 'base64'),
      mac: parts[1] ? Buffer.from(parts[1], 'base64') : null
    };
  }

  throw new Error(`暂不支持的密文加密类型: ${encType}`);
}

function decryptSymmetricToBuffer(cipherString, symKey) {
  if (!cipherString) return null;
  const parsed = parseCipherString(cipherString);
  if (!parsed) return null;

  if (parsed.encType === ENC_TYPE_AES_CBC_256_HMAC_SHA256_B64) {
    if (!symKey || !symKey.encKey || !symKey.macKey) {
      throw new Error('缺少 HMAC 校验密钥');
    }
    const computedMac = crypto
      .createHmac('sha256', symKey.macKey)
      .update(parsed.iv)
      .update(parsed.ct)
      .digest();
    if (
      !parsed.mac ||
      parsed.mac.length !== computedMac.length ||
      !crypto.timingSafeEqual(computedMac, parsed.mac)
    ) {
      throw new Error('密文完整性校验失败（主密码错误或数据已损坏）');
    }
    const decipher = crypto.createDecipheriv('aes-256-cbc', symKey.encKey, parsed.iv);
    return Buffer.concat([decipher.update(parsed.ct), decipher.final()]);
  }

  if (parsed.encType === ENC_TYPE_AES_CBC_256_B64) {
    if (!symKey || !symKey.encKey) {
      throw new Error('缺少对称加密密钥');
    }
    const decipher = crypto.createDecipheriv('aes-256-cbc', symKey.encKey, parsed.iv);
    return Buffer.concat([decipher.update(parsed.ct), decipher.final()]);
  }

  throw new Error(`密文类型 ${parsed.encType} 不能使用对称密钥解密`);
}

function decryptSymmetricToString(cipherString, symKey) {
  if (cipherString === null || cipherString === undefined || cipherString === '') {
    return '';
  }
  const buf = decryptSymmetricToBuffer(cipherString, symKey);
  return buf ? buf.toString('utf8') : '';
}

function decryptProtectedSymmetricKey(protectedKeyCipher, masterKey) {
  const parsed = parseCipherString(protectedKeyCipher);
  if (!parsed) {
    throw new Error('缺少账户加密密钥（profile.key）');
  }
  const keyPair = parsed.encType === ENC_TYPE_AES_CBC_256_B64
    ? { encKey: masterKey, macKey: null }
    : stretchMasterKey(masterKey);

  const rawSymKey = decryptSymmetricToBuffer(protectedKeyCipher, keyPair);
  return splitSymmetricKey(rawSymKey);
}

function decryptPrivateKey(encryptedPrivateKey, userSymKey) {
  if (!encryptedPrivateKey) return null;
  const der = decryptSymmetricToBuffer(encryptedPrivateKey, userSymKey);
  if (!der || der.length === 0) return null;
  return crypto.createPrivateKey({
    key: der,
    format: 'der',
    type: 'pkcs8'
  });
}

function decryptOrganizationKey(encryptedOrgKey, rsaPrivateKey) {
  if (!encryptedOrgKey || !rsaPrivateKey) return null;
  const parsed = parseCipherString(encryptedOrgKey);
  if (!parsed) return null;

  let oaepHash;
  if (
    parsed.encType === ENC_TYPE_RSA_2048_OAEP_SHA1_B64 ||
    parsed.encType === ENC_TYPE_RSA_2048_OAEP_SHA1_HMAC_SHA256_B64
  ) {
    oaepHash = 'sha1';
  } else if (
    parsed.encType === ENC_TYPE_RSA_2048_OAEP_SHA256_B64 ||
    parsed.encType === ENC_TYPE_RSA_2048_OAEP_SHA256_HMAC_SHA256_B64
  ) {
    oaepHash = 'sha256';
  } else {
    throw new Error(`不支持的组织密钥加密类型: ${parsed.encType}`);
  }

  const rawOrgKey = crypto.privateDecrypt(
    {
      key: rsaPrivateKey,
      padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash
    },
    parsed.ct
  );
  return splitSymmetricKey(rawOrgKey);
}

/**
 * 使用主密码对 API Key 凭证做 AES-256-GCM 封装，供 uTools 云同步数据库安全存储。
 */
async function wrapWithPassphrase(payload, passphrase, aad, options = {}) {
  if (typeof passphrase !== 'string' || !passphrase) {
    throw new Error('口令不能为空');
  }
  const iterations = Number(options.iterations || DEFAULT_LOCAL_WRAP_ITERATIONS);
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = await pbkdf2Async(
    Buffer.from(passphrase, 'utf8'),
    Buffer.concat([aad, salt]),
    iterations,
    32,
    'sha256'
  );

  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  key.fill(0);

  return {
    version: 1,
    alg: 'aes-256-gcm',
    kdf: 'pbkdf2-sha256',
    iterations,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ct: ct.toString('base64')
  };
}

async function unwrapWithPassphrase(wrapped, passphrase, aad, failMessage) {
  if (!wrapped || typeof wrapped !== 'object' || wrapped.version !== 1 || wrapped.alg !== 'aes-256-gcm') {
    throw new Error('加密数据格式不受支持');
  }
  if (typeof passphrase !== 'string' || !passphrase) {
    throw new Error(failMessage || '口令不能为空');
  }

  const iterations = Number(wrapped.iterations);
  if (!Number.isInteger(iterations) || iterations < 1000 || iterations > 5000000) {
    throw new Error('加密配置迭代参数异常');
  }

  const salt = Buffer.from(String(wrapped.salt || ''), 'base64');
  const iv = Buffer.from(String(wrapped.iv || ''), 'base64');
  const tag = Buffer.from(String(wrapped.tag || ''), 'base64');
  const ct = Buffer.from(String(wrapped.ct || ''), 'base64');

  const key = await pbkdf2Async(
    Buffer.from(passphrase, 'utf8'),
    Buffer.concat([aad, salt]),
    iterations,
    32,
    'sha256'
  );

  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
    return JSON.parse(plain);
  } catch (_) {
    throw new Error(failMessage || '口令不正确');
  } finally {
    key.fill(0);
  }
}

function wrapAccountSecret(payload, masterPassword, options = {}) {
  return wrapWithPassphrase(payload, masterPassword, LOCAL_WRAP_AAD, options);
}

function unwrapAccountSecret(wrapped, masterPassword) {
  return unwrapWithPassphrase(wrapped, masterPassword, LOCAL_WRAP_AAD, '主密码不正确，无法解锁同步配置');
}

function wrapPinSession(payload, pin, options = {}) {
  return wrapWithPassphrase(payload, pin, PIN_WRAP_AAD, options);
}

function unwrapPinSession(wrapped, pin) {
  return unwrapWithPassphrase(wrapped, pin, PIN_WRAP_AAD, 'PIN 码不正确');
}

/**
 * 供测试与离线验证使用：按 Bitwarden Type 2 格式加密字符串。
 */
function encryptSymmetricType2(plaintext, symKey, ivOverride) {
  const iv = ivOverride || crypto.randomBytes(16);
  const data = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(String(plaintext), 'utf8');
  const cipher = crypto.createCipheriv('aes-256-cbc', symKey.encKey, iv);
  const ct = Buffer.concat([cipher.update(data), cipher.final()]);
  const mac = crypto
    .createHmac('sha256', symKey.macKey)
    .update(iv)
    .update(ct)
    .digest();
  return `2.${iv.toString('base64')}|${ct.toString('base64')}|${mac.toString('base64')}`;
}

module.exports = {
  KDF_TYPE_PBKDF2,
  KDF_TYPE_ARGON2ID,
  ENC_TYPE_AES_CBC_256_B64,
  ENC_TYPE_AES_CBC_256_HMAC_SHA256_B64,
  ENC_TYPE_RSA_2048_OAEP_SHA256_B64,
  ENC_TYPE_RSA_2048_OAEP_SHA1_B64,
  hkdfExpandSha256,
  deriveMasterKey,
  stretchMasterKey,
  splitSymmetricKey,
  parseCipherString,
  decryptSymmetricToBuffer,
  decryptSymmetricToString,
  decryptProtectedSymmetricKey,
  decryptPrivateKey,
  decryptOrganizationKey,
  wrapAccountSecret,
  unwrapAccountSecret,
  wrapPinSession,
  unwrapPinSession,
  encryptSymmetricType2
};
