'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const {
  KDF_TYPE_PBKDF2,
  KDF_TYPE_ARGON2ID,
  deriveMasterKey,
  stretchMasterKey,
  splitSymmetricKey,
  decryptSymmetricToString,
  decryptProtectedSymmetricKey,
  decryptPrivateKey,
  decryptOrganizationKey,
  wrapAccountSecret,
  unwrapAccountSecret,
  encryptSymmetricType2
} = require('../src/core/crypto');

describe('Bitwarden cryptography', () => {
  it('derives PBKDF2-SHA256 master key and decrypts Type 2 protected symmetric key', async () => {
    const masterKey = await deriveMasterKey('correct-horse-battery-staple', 'Alice@Example.com', {
      kdf: KDF_TYPE_PBKDF2,
      kdfIterations: 10000
    });
    assert.equal(masterKey.length, 32);

    const stretched = stretchMasterKey(masterKey);
    const rawUserSymKey = crypto.randomBytes(64);
    const protectedKey = encryptSymmetricType2(rawUserSymKey, stretched);

    const recovered = decryptProtectedSymmetricKey(protectedKey, masterKey);
    assert.deepEqual(recovered.encKey, rawUserSymKey.subarray(0, 32));
    assert.deepEqual(recovered.macKey, rawUserSymKey.subarray(32, 64));

    const cipherText = encryptSymmetricType2('超级秘密密码123!', recovered);
    assert.equal(decryptSymmetricToString(cipherText, recovered), '超级秘密密码123!');

    // 篡改密文应触发 HMAC 校验失败
    const parts = cipherText.split('|');
    const badMac = Buffer.alloc(32, 0).toString('base64');
    assert.throws(
      () => decryptSymmetricToString(`${parts[0]}|${parts[1]}|${badMac}`, recovered),
      /完整性校验失败/
    );
  });

  it('derives Argon2id master key via WASM (hash-wasm)', async () => {
    const key1 = await deriveMasterKey('MyArgon2Pass!', 'user@example.com', {
      kdf: KDF_TYPE_ARGON2ID,
      kdfIterations: 2,
      kdfMemory: 16,
      kdfParallelism: 1
    });
    const key2 = await deriveMasterKey('MyArgon2Pass!', 'USER@EXAMPLE.COM', {
      kdf: KDF_TYPE_ARGON2ID,
      kdfIterations: 2,
      kdfMemory: 16,
      kdfParallelism: 1
    });
    assert.equal(key1.length, 32);
    assert.deepEqual(key1, key2);
  });

  it('supports legacy Type 0 AES-256-CBC decryption', () => {
    const encKey = crypto.randomBytes(32);
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv('aes-256-cbc', encKey, iv);
    const ct = Buffer.concat([cipher.update(Buffer.from('legacy-value', 'utf8')), cipher.final()]);
    const cipherStr = `0.${iv.toString('base64')}|${ct.toString('base64')}`;

    assert.equal(decryptSymmetricToString(cipherStr, { encKey, macKey: null }), 'legacy-value');
  });

  it('decrypts RSA-OAEP-SHA1 and RSA-OAEP-SHA256 organization keys', () => {
    const userSymKey = splitSymmetricKey(crypto.randomBytes(64));
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048
    });
    const pkcs8Der = privateKey.export({ type: 'pkcs8', format: 'der' });
    const encPrivateKey = encryptSymmetricType2(pkcs8Der, userSymKey);

    const recoveredPriv = decryptPrivateKey(encPrivateKey, userSymKey);
    const orgRawKey = crypto.randomBytes(64);

    const encOrgSha1 = crypto.publicEncrypt(
      { key: publicKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' },
      orgRawKey
    );
    const decOrgSha1 = decryptOrganizationKey(`4.${encOrgSha1.toString('base64')}`, recoveredPriv);
    assert.deepEqual(decOrgSha1.encKey, orgRawKey.subarray(0, 32));
    assert.deepEqual(decOrgSha1.macKey, orgRawKey.subarray(32, 64));

    const encOrgSha256 = crypto.publicEncrypt(
      { key: publicKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      orgRawKey
    );
    const decOrgSha256 = decryptOrganizationKey(`3.${encOrgSha256.toString('base64')}`, recoveredPriv);
    assert.deepEqual(decOrgSha256.encKey, orgRawKey.subarray(0, 32));
  });

  it('wraps and unwraps API key secrets with AES-256-GCM', async () => {
    const secret = { clientId: 'user.1234', clientSecret: 'top-secret-api-key' };
    const wrapped = await wrapAccountSecret(secret, 'MasterPass#2026', { iterations: 2000 });
    assert.equal(wrapped.alg, 'aes-256-gcm');

    const unwrapped = await unwrapAccountSecret(wrapped, 'MasterPass#2026');
    assert.deepEqual(unwrapped, secret);

    await assert.rejects(
      () => unwrapAccountSecret(wrapped, 'WrongPassword'),
      /主密码不正确/
    );
  });
});
