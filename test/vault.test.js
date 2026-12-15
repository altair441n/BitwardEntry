'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { splitSymmetricKey, encryptSymmetricType2 } = require('../src/core/crypto');
const {
  ITEM_TYPE,
  extractFaviconHost,
  detectCardBrand,
  decryptVaultPayload,
  toSummary,
  toDetail,
  getFieldValue,
  searchItems
} = require('../src/core/vault');

function createFixtureSyncData(userKey) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pkcs8Der = privateKey.export({ type: 'pkcs8', format: 'der' });
  const encPrivateKey = encryptSymmetricType2(pkcs8Der, userKey);

  const orgRawKey = crypto.randomBytes(64);
  const orgKey = splitSymmetricKey(orgRawKey);
  const encOrgKey = `4.${crypto.publicEncrypt(
    { key: publicKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha1' },
    orgRawKey
  ).toString('base64')}`;

  const itemRawKey = crypto.randomBytes(64);
  const perItemKey = splitSymmetricKey(itemRawKey);
  const encPerItemKey = encryptSymmetricType2(itemRawKey, userKey);

  const e = (text, key = userKey) => encryptSymmetricType2(text, key);

  return {
    profile: {
      privateKey: encPrivateKey,
      organizations: [{ id: 'org-1', name: '开发团队', key: encOrgKey }]
    },
    folders: [{ id: 'folder-1', name: e('常用服务') }],
    ciphers: [
      {
        id: 'item-login',
        type: ITEM_TYPE.LOGIN,
        favorite: true,
        folderId: 'folder-1',
        key: encPerItemKey,
        name: e('GitHub', perItemKey),
        notes: e('恢复码在抽屉里', perItemKey),
        login: {
          username: e('altair@example.com', perItemKey),
          password: e('gh_super_secret', perItemKey),
          totp: e('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', perItemKey),
          uris: [
            { uri: e('https://github.com/login', perItemKey) },
            { uri: e('https://gist.github.com', perItemKey) }
          ]
        },
        fields: [
          { name: e('Token 备注', perItemKey), value: e('ci-deploy', perItemKey), type: 0 },
          { name: e('API PIN', perItemKey), value: e('998877', perItemKey), type: 1 }
        ]
      },
      {
        id: 'item-card',
        type: ITEM_TYPE.CARD,
        favorite: false,
        name: e('招商银行 Visa'),
        card: {
          cardholderName: e('ALTAIR CHEN'),
          brand: e('Visa'),
          number: e('4111 2222 3333 4444'),
          expMonth: e('8'),
          expYear: e('2029'),
          code: e('789')
        },
        fields: []
      },
      {
        id: 'item-org',
        type: ITEM_TYPE.LOGIN,
        organizationId: 'org-1',
        name: e('公司后台', orgKey),
        login: {
          username: e('admin', orgKey),
          password: e('org_pass_456', orgKey),
          uris: []
        },
        fields: []
      },
      {
        id: 'item-deleted',
        type: ITEM_TYPE.NOTE,
        deletedDate: '2026-01-01T00:00:00Z',
        name: e('已删除条目'),
        notes: e('should not appear')
      }
    ]
  };
}

describe('vault decryption, projection and search', () => {
  it('decrypts logins, cards, custom fields, folders and org items while hiding deleted items', () => {
    const userKey = splitSymmetricKey(crypto.randomBytes(64));
    const syncData = createFixtureSyncData(userKey);
    const { items, folders, orgCount } = decryptVaultPayload(syncData, userKey);

    assert.equal(orgCount, 1);
    assert.equal(folders.length, 1);
    assert.equal(folders[0].name, '常用服务');
    assert.equal(items.length, 3);

    const gh = items.find((i) => i.id === 'item-login');
    assert.equal(gh.folderName, '常用服务');
    assert.equal(gh.login.uris.length, 2);
    assert.equal(gh.fields[1].hidden, true);

    const card = items.find((i) => i.id === 'item-card');
    assert.equal(card.card.number, '4111222233334444');
    assert.equal(card.card.maskedNumber, '•••• 4444');
    assert.equal(card.card.expiry, '08/29');

    const orgItem = items.find((i) => i.id === 'item-org');
    assert.equal(orgItem.organizationName, '开发团队');
    assert.equal(orgItem.login.password, 'org_pass_456');

    // 摘要与详情默认不泄露密码、卡号、CVV 和隐藏自定义字段明文
    const summaryJson = JSON.stringify(toSummary(gh));
    assert.equal(summaryJson.includes('gh_super_secret'), false);
    assert.equal(summaryJson.includes('998877'), false);

    const detailJson = JSON.stringify(toDetail(gh));
    assert.equal(detailJson.includes('gh_super_secret'), false);
    assert.equal(detailJson.includes('998877'), false);

    const cardDetailJson = JSON.stringify(toDetail(card));
    assert.equal(cardDetailJson.includes('4111222233334444'), false);
    assert.equal(cardDetailJson.includes('789'), false);

    // 按需取字段返回干净卡号和带空格显示值
    const cardNumField = getFieldValue(card, 'cardNumber');
    assert.equal(cardNumField.value, '4111222233334444');
    assert.equal(cardNumField.displayValue, '4111 2222 3333 4444');
  });

  it('searches across title, URL, card last4, custom fields and categories', () => {
    const userKey = splitSymmetricKey(crypto.randomBytes(64));
    const { items } = decryptVaultPayload(createFixtureSyncData(userKey), userKey);

    assert.equal(searchItems(items, { query: 'gist.github' })[0].id, 'item-login');
    assert.equal(searchItems(items, { query: '4444' })[0].id, 'item-card');
    assert.equal(searchItems(items, { query: 'ci-deploy' })[0].id, 'item-login');
    assert.equal(searchItems(items, { category: 'card' }).length, 1);
    assert.equal(searchItems(items, { category: 'favorite' }).length, 1);
    assert.deepEqual(searchItems(items, { folderId: '__none__' }).map((i) => i.id), ['item-org', 'item-card']);
    // 隐藏自定义字段的值不参与明文搜索泄露
    assert.equal(searchItems(items, { query: '998877' }).length, 0);

    // 中文全拼与首字母搜索（标题、文件夹、组织、自定义字段名）
    assert.equal(searchItems(items, { query: 'zsyh' })[0].id, 'item-card');
    assert.equal(searchItems(items, { query: 'zhaoshang' })[0].id, 'item-card');
    assert.equal(searchItems(items, { query: 'gsht' })[0].id, 'item-org');
    assert.equal(searchItems(items, { query: 'cyfw' })[0].id, 'item-login');
  });

  it('extracts only public favicon hosts and skips private/local hosts', () => {
    assert.equal(extractFaviconHost(['https://github.com/login']), 'github.com');
    assert.equal(extractFaviconHost(['http://192.168.1.5:8080', 'https://aiven.io']), 'aiven.io');
    assert.equal(extractFaviconHost(['http://localhost:3000', 'http://nas.local']), '');
    assert.equal(extractFaviconHost(['androidapp://com.example']), '');
  });

  it('detects payment card brand from explicit label or BIN prefix', () => {
    assert.equal(detectCardBrand('Visa', '').key, 'visa');
    assert.equal(detectCardBrand('', '5200123456789012').key, 'mastercard');
    assert.equal(detectCardBrand('', '6225880123456789').key, 'unionpay');
    assert.equal(detectCardBrand('', '371449635398431').key, 'amex');
    assert.equal(detectCardBrand('', '3528000000000000').key, 'jcb');
    assert.equal(detectCardBrand('', '99990000').key, 'other');
  });

  it('ranks recently used items ahead of non-recent items when query is empty', () => {
    const userKey = splitSymmetricKey(crypto.randomBytes(64));
    const { items } = decryptVaultPayload(createFixtureSyncData(userKey), userKey);
    const ranked = searchItems(items, {
      query: '',
      recents: {
        'item-org': { lastUsedAt: 2000, count: 2 }
      }
    });
    // favorite ('item-login') stays first, then recently used ('item-org'), then remaining ('item-card')
    assert.deepEqual(ranked.map((i) => i.id), ['item-login', 'item-org', 'item-card']);
  });

  it('decrypts and searches Bitwarden Type 5 SSH key items while keeping privateKey masked in detail', () => {
    const userKey = splitSymmetricKey(crypto.randomBytes(64));
    const syncData = {
      profile: { organizations: [] },
      folders: [],
      ciphers: [
        {
          id: 'item-ssh',
          type: 5,
          name: encryptSymmetricType2('Prod Deploy Key', userKey),
          sshKey: {
            publicKey: encryptSymmetricType2('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestKey deploy@prod', userKey),
            privateKey: encryptSymmetricType2('-----BEGIN OPENSSH PRIVATE KEY-----\nSECRET\n-----END OPENSSH PRIVATE KEY-----', userKey),
            keyFingerprint: encryptSymmetricType2('SHA256:abcdef123456', userKey)
          }
        }
      ]
    };

    const { items } = decryptVaultPayload(syncData, userKey);
    assert.equal(items.length, 1);
    const ssh = items[0];
    assert.equal(ssh.type, 5);

    const detail = toDetail(ssh);
    assert.equal(detail.sshKey.keyFingerprint, 'SHA256:abcdef123456');
    assert.equal(detail.sshKey.hasPrivateKey, true);
    assert.equal(detail.sshKey.privateKey, undefined);

    assert.equal(getFieldValue(ssh, 'sshPublicKey').value.startsWith('ssh-ed25519 '), true);
    assert.equal(getFieldValue(ssh, 'sshPrivateKey').sensitive, true);
    assert.equal(searchItems(items, { category: 'ssh' }).length, 1);
    assert.equal(searchItems(items, { query: 'abcdef123456' })[0].id, 'item-ssh');
    // 私钥内容不参与明文搜索
    assert.equal(searchItems(items, { query: 'OPENSSH PRIVATE' }).length, 0);
  });
});
