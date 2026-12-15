'use strict';

const PinyinMatch = require('pinyin-match');
const {
  decryptSymmetricToBuffer,
  decryptSymmetricToString,
  decryptPrivateKey,
  decryptOrganizationKey,
  splitSymmetricKey
} = require('./crypto');
const { validateOpenableUrl, isLocalOrPrivateHost } = require('./security');

const HAS_CJK_RE = /[\u4e00-\u9fff]/;
const HAS_ASCII_LETTER_RE = /[a-z]/;

const ITEM_TYPE = Object.freeze({
  LOGIN: 1,
  NOTE: 2,
  CARD: 3,
  IDENTITY: 4,
  SSH_KEY: 5
});

const FIELD_TYPE = Object.freeze({
  TEXT: 0,
  HIDDEN: 1,
  BOOLEAN: 2,
  LINKED: 3
});

function pick(obj, ...keys) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null) return obj[k];
  }
  return undefined;
}

function safeDecrypt(cipherText, symKey) {
  if (!cipherText || typeof cipherText !== 'string') return '';
  try {
    return decryptSymmetricToString(cipherText, symKey);
  } catch (_) {
    return '';
  }
}

function maskCardNumber(number) {
  const digits = String(number || '').replace(/\s+/g, '');
  if (!digits) return '';
  if (digits.length <= 4) return digits;
  return `•••• ${digits.slice(-4)}`;
}

function formatCardNumber(number) {
  const digits = String(number || '').replace(/\s+/g, '');
  if (!digits) return '';
  return digits.replace(/(.{4})/g, '$1 ').trim();
}

function formatCardExpiry(expMonth, expYear) {
  const m = String(expMonth || '').trim();
  const y = String(expYear || '').trim();
  if (!m && !y) return '';
  const mm = m ? m.padStart(2, '0') : '--';
  const yy = y.length === 4 ? y.slice(2) : (y || '--');
  return `${mm}/${yy}`;
}

function extractHost(rawUrl) {
  const checked = validateOpenableUrl(rawUrl);
  if (!checked.ok) return String(rawUrl || '').trim();
  try {
    return new URL(checked.url).host;
  } catch (_) {
    return checked.url;
  }
}

/**
 * 提取可用于请求 Favicon 的公网主机名；
 * 显式跳过本机/局域网地址（localhost、内网 IP、.local 等），避免泄漏内网拓扑。
 */
function extractFaviconHost(uris) {
  if (!Array.isArray(uris) || !uris.length) return '';
  for (const raw of uris) {
    const checked = validateOpenableUrl(raw);
    if (!checked.ok) continue;
    try {
      const parsed = new URL(checked.url);
      const hostname = parsed.hostname.toLowerCase();
      if (!hostname || isLocalOrPrivateHost(hostname)) continue;
      if (!hostname.includes('.')) continue;
      return parsed.port ? `${hostname}:${parsed.port}` : hostname;
    } catch (_) {
      continue;
    }
  }
  return '';
}

function detectCardBrand(rawBrand, rawNumber) {
  const brandStr = String(rawBrand || '').trim().toLowerCase();
  const digits = String(rawNumber || '').replace(/\D+/g, '');

  if (brandStr.includes('visa')) return { key: 'visa', label: 'Visa' };
  if (brandStr.includes('master')) return { key: 'mastercard', label: 'Mastercard' };
  if (brandStr.includes('unionpay') || brandStr.includes('银联')) return { key: 'unionpay', label: 'UnionPay' };
  if (brandStr.includes('amex') || brandStr.includes('american express')) return { key: 'amex', label: 'Amex' };
  if (brandStr.includes('jcb')) return { key: 'jcb', label: 'JCB' };
  if (brandStr.includes('discover')) return { key: 'discover', label: 'Discover' };
  if (brandStr.includes('diners')) return { key: 'diners', label: 'Diners Club' };
  if (brandStr.includes('maestro')) return { key: 'maestro', label: 'Maestro' };

  if (digits) {
    if (/^4/.test(digits)) return { key: 'visa', label: rawBrand || 'Visa' };
    if (/^(5[1-5]|222[1-9]|22[3-9]\d|2[3-6]\d{2}|27[01]\d|2720)/.test(digits)) {
      return { key: 'mastercard', label: rawBrand || 'Mastercard' };
    }
    if (/^62/.test(digits)) return { key: 'unionpay', label: rawBrand || 'UnionPay' };
    if (/^3[47]/.test(digits)) return { key: 'amex', label: rawBrand || 'Amex' };
    if (/^35(2[89]|[3-8]\d)/.test(digits)) return { key: 'jcb', label: rawBrand || 'JCB' };
    if (/^(6011|65|64[4-9])/.test(digits)) return { key: 'discover', label: rawBrand || 'Discover' };
  }

  return { key: 'other', label: rawBrand || '支付卡' };
}

function resolveOrgKeys(profile, userSymKey) {
  const orgKeys = new Map();
  const orgNames = new Map();
  const orgs = pick(profile, 'organizations', 'Organizations') || [];

  let rsaPrivateKey = null;
  const encryptedPrivateKey = pick(profile, 'privateKey', 'PrivateKey');
  if (encryptedPrivateKey) {
    try {
      rsaPrivateKey = decryptPrivateKey(encryptedPrivateKey, userSymKey);
    } catch (_) {
      rsaPrivateKey = null;
    }
  }

  for (const org of orgs) {
    const id = pick(org, 'id', 'Id');
    if (!id) continue;
    const name = pick(org, 'name', 'Name') || '';
    if (name) orgNames.set(id, name);

    const encOrgKey = pick(org, 'key', 'Key');
    if (encOrgKey && rsaPrivateKey) {
      try {
        const key = decryptOrganizationKey(encOrgKey, rsaPrivateKey);
        if (key) orgKeys.set(id, key);
      } catch (_) {
        // 单个组织密钥失败不影响其余个人条目解密
      }
    }
  }

  return { orgKeys, orgNames };
}

function decryptVaultPayload(syncData, userSymKey) {
  const profile = pick(syncData, 'profile', 'Profile') || {};
  const rawFolders = pick(syncData, 'folders', 'Folders') || [];
  const rawCiphers = pick(syncData, 'ciphers', 'Ciphers') || [];

  const { orgKeys, orgNames } = resolveOrgKeys(profile, userSymKey);

  const folderMap = new Map();
  const folders = [];
  for (const f of rawFolders) {
    const id = pick(f, 'id', 'Id');
    const encName = pick(f, 'name', 'Name');
    if (!id) continue;
    const name = safeDecrypt(encName, userSymKey) || '未命名文件夹';
    folderMap.set(id, name);
    folders.push({ id, name });
  }
  folders.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));

  const items = [];

  for (const cipher of rawCiphers) {
    if (pick(cipher, 'deletedDate', 'DeletedDate')) continue;

    const id = pick(cipher, 'id', 'Id');
    const type = Number(pick(cipher, 'type', 'Type'));
    if (!id || !type) continue;

    const organizationId = pick(cipher, 'organizationId', 'OrganizationId') || null;
    const baseKey = organizationId ? orgKeys.get(organizationId) : userSymKey;
    if (!baseKey) continue;

    // Bitwarden 新版条目启用了独立条目密钥 cipher.key（由用户或组织对称密钥封装）
    let itemKey = baseKey;
    let ownsItemKey = false;
    const encryptedCipherKey = pick(cipher, 'key', 'Key');
    if (encryptedCipherKey && typeof encryptedCipherKey === 'string') {
      try {
        const rawCipherKey = decryptSymmetricToBuffer(encryptedCipherKey, baseKey);
        itemKey = splitSymmetricKey(rawCipherKey);
        ownsItemKey = true;
      } catch (_) {
        continue;
      }
    }

    try {
      const name = safeDecrypt(pick(cipher, 'name', 'Name'), itemKey) || '未命名条目';
      const notes = safeDecrypt(pick(cipher, 'notes', 'Notes'), itemKey);
      const folderId = pick(cipher, 'folderId', 'FolderId') || null;
      const folderName = folderId ? (folderMap.get(folderId) || '') : '';
      const organizationName = organizationId ? (orgNames.get(organizationId) || '') : '';
      const favorite = Boolean(pick(cipher, 'favorite', 'Favorite'));
      const reprompt = Number(pick(cipher, 'reprompt', 'Reprompt') || 0) === 1;
      const revisionDate = pick(cipher, 'revisionDate', 'RevisionDate') || '';

      const rawFields = pick(cipher, 'fields', 'Fields') || [];
      const fields = rawFields.map((field, index) => {
        const fType = Number(pick(field, 'type', 'Type') || 0);
        const fName = safeDecrypt(pick(field, 'name', 'Name'), itemKey) || `字段 ${index + 1}`;
        const fValue = safeDecrypt(pick(field, 'value', 'Value'), itemKey);
        const linkedId = pick(field, 'linkedId', 'LinkedId');
        return {
          index,
          type: fType,
          name: fName,
          value: fValue,
          linkedId: linkedId ?? null,
          hidden: fType === FIELD_TYPE.HIDDEN
        };
      });

      const item = {
        id,
        type,
        name,
        notes,
        favorite,
        reprompt,
        folderId,
        folderName,
        organizationId,
        organizationName,
        revisionDate,
        fields,
        login: null,
        card: null,
        identity: null,
        sshKey: null
      };

      if (type === ITEM_TYPE.LOGIN) {
        const loginObj = pick(cipher, 'login', 'Login') || {};
        const rawUris = pick(loginObj, 'uris', 'Uris') || [];
        const uris = rawUris
          .map((u) => safeDecrypt(pick(u, 'uri', 'Uri'), itemKey))
          .filter(Boolean);
        const legacyUri = safeDecrypt(pick(loginObj, 'uri', 'Uri'), itemKey);
        if (legacyUri && !uris.includes(legacyUri)) {
          uris.unshift(legacyUri);
        }

        item.login = {
          username: safeDecrypt(pick(loginObj, 'username', 'Username'), itemKey),
          password: safeDecrypt(pick(loginObj, 'password', 'Password'), itemKey),
          totp: safeDecrypt(pick(loginObj, 'totp', 'Totp'), itemKey),
          uris,
          faviconHost: extractFaviconHost(uris)
        };
      } else if (type === ITEM_TYPE.CARD) {
        const cardObj = pick(cipher, 'card', 'Card') || {};
        const rawNumber = safeDecrypt(pick(cardObj, 'number', 'Number'), itemKey);
        const cleanNumber = rawNumber.replace(/\s+/g, '');
        const expMonth = safeDecrypt(pick(cardObj, 'expMonth', 'ExpMonth'), itemKey);
        const expYear = safeDecrypt(pick(cardObj, 'expYear', 'ExpYear'), itemKey);
        const rawBrand = safeDecrypt(pick(cardObj, 'brand', 'Brand'), itemKey);
        const brandInfo = detectCardBrand(rawBrand, cleanNumber);
        item.card = {
          cardholderName: safeDecrypt(pick(cardObj, 'cardholderName', 'CardholderName'), itemKey),
          brand: brandInfo.label,
          brandKey: brandInfo.key,
          number: cleanNumber,
          formattedNumber: formatCardNumber(cleanNumber),
          maskedNumber: maskCardNumber(cleanNumber),
          last4: cleanNumber.length >= 4 ? cleanNumber.slice(-4) : cleanNumber,
          expMonth,
          expYear,
          expiry: formatCardExpiry(expMonth, expYear),
          code: safeDecrypt(pick(cardObj, 'code', 'Code'), itemKey)
        };
      } else if (type === ITEM_TYPE.IDENTITY) {
        const idObj = pick(cipher, 'identity', 'Identity') || {};
        const title = safeDecrypt(pick(idObj, 'title', 'Title'), itemKey);
        const firstName = safeDecrypt(pick(idObj, 'firstName', 'FirstName'), itemKey);
        const middleName = safeDecrypt(pick(idObj, 'middleName', 'MiddleName'), itemKey);
        const lastName = safeDecrypt(pick(idObj, 'lastName', 'LastName'), itemKey);
        const fullName = [title, firstName, middleName, lastName].filter(Boolean).join(' ').trim();
        const addressParts = [
          safeDecrypt(pick(idObj, 'address1', 'Address1'), itemKey),
          safeDecrypt(pick(idObj, 'address2', 'Address2'), itemKey),
          safeDecrypt(pick(idObj, 'address3', 'Address3'), itemKey),
          safeDecrypt(pick(idObj, 'city', 'City'), itemKey),
          safeDecrypt(pick(idObj, 'state', 'State'), itemKey),
          safeDecrypt(pick(idObj, 'postalCode', 'PostalCode'), itemKey),
          safeDecrypt(pick(idObj, 'country', 'Country'), itemKey)
        ].filter(Boolean);

        item.identity = {
          fullName,
          username: safeDecrypt(pick(idObj, 'username', 'Username'), itemKey),
          company: safeDecrypt(pick(idObj, 'company', 'Company'), itemKey),
          email: safeDecrypt(pick(idObj, 'email', 'Email'), itemKey),
          phone: safeDecrypt(pick(idObj, 'phone', 'Phone'), itemKey),
          ssn: safeDecrypt(pick(idObj, 'ssn', 'Ssn'), itemKey),
          passportNumber: safeDecrypt(pick(idObj, 'passportNumber', 'PassportNumber'), itemKey),
          licenseNumber: safeDecrypt(pick(idObj, 'licenseNumber', 'LicenseNumber'), itemKey),
          address: addressParts.join(', ')
        };
      } else if (type === ITEM_TYPE.SSH_KEY) {
        const sshObj = pick(cipher, 'sshKey', 'SshKey') || {};
        item.sshKey = {
          privateKey: safeDecrypt(pick(sshObj, 'privateKey', 'PrivateKey'), itemKey),
          publicKey: safeDecrypt(pick(sshObj, 'publicKey', 'PublicKey'), itemKey),
          keyFingerprint: safeDecrypt(pick(sshObj, 'keyFingerprint', 'KeyFingerprint'), itemKey)
        };
      }

      items.push(item);
    } finally {
      if (ownsItemKey) {
        if (Buffer.isBuffer(itemKey.encKey)) itemKey.encKey.fill(0);
        if (Buffer.isBuffer(itemKey.macKey)) itemKey.macKey.fill(0);
      }
    }
  }

  items.sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-CN');
  });

  return {
    items,
    folders,
    orgCount: orgKeys.size
  };
}

function buildSubtitle(item) {
  if (item.type === ITEM_TYPE.LOGIN && item.login) {
    if (item.login.username) return item.login.username;
    if (item.login.uris && item.login.uris.length > 0) return extractHost(item.login.uris[0]);
    return '登录信息';
  }
  if (item.type === ITEM_TYPE.CARD && item.card) {
    const parts = [item.card.brand, item.card.maskedNumber].filter(Boolean);
    return parts.join(' · ') || item.card.cardholderName || '支付卡';
  }
  if (item.type === ITEM_TYPE.IDENTITY && item.identity) {
    return item.identity.fullName || item.identity.email || item.identity.phone || '身份信息';
  }
  if (item.type === ITEM_TYPE.SSH_KEY && item.sshKey) {
    if (item.sshKey.keyFingerprint) return item.sshKey.keyFingerprint;
    if (item.sshKey.publicKey) return item.sshKey.publicKey.replace(/\s+/g, ' ').slice(0, 48);
    return 'SSH 密钥';
  }
  if (item.notes) {
    return item.notes.replace(/\s+/g, ' ').slice(0, 48);
  }
  return '安全笔记';
}

function toSummary(item, recentMeta) {
  return {
    id: item.id,
    type: item.type,
    name: item.name,
    subtitle: buildSubtitle(item),
    favorite: item.favorite,
    reprompt: item.reprompt,
    folderId: item.folderId,
    folderName: item.folderName,
    organizationName: item.organizationName,
    hasTotp: Boolean(item.login && item.login.totp),
    hasPassword: Boolean(item.login && item.login.password),
    hasCardNumber: Boolean(item.card && item.card.number),
    cardBrandKey: item.card ? item.card.brandKey : '',
    faviconHost: item.login ? (item.login.faviconHost || '') : '',
    primaryUrl: item.login && item.login.uris && item.login.uris[0] ? item.login.uris[0] : '',
    fieldCount: item.fields.length,
    revisionDate: item.revisionDate,
    lastUsedAt: recentMeta && recentMeta.lastUsedAt ? recentMeta.lastUsedAt : 0
  };
}

/**
 * 详情投影：默认把高敏字段（密码、卡号、CVV、隐藏自定义字段、证件号）打码，
 * 仅在前端明确点「显示」时按字段请求明文，降低渲染层暴露面。
 */
function toDetail(item) {
  const detail = {
    id: item.id,
    type: item.type,
    name: item.name,
    favorite: item.favorite,
    reprompt: item.reprompt,
    folderName: item.folderName,
    organizationName: item.organizationName,
    revisionDate: item.revisionDate,
    notes: item.notes,
    fields: item.fields.map((f) => ({
      index: f.index,
      type: f.type,
      name: f.name,
      hidden: f.hidden,
      hasValue: Boolean(f.value),
      value: f.hidden ? '' : f.value,
      masked: f.hidden && f.value ? '••••••••' : ''
    })),
    login: null,
    card: null,
    identity: null,
    sshKey: null
  };

  if (item.login) {
    detail.login = {
      username: item.login.username,
      hasPassword: Boolean(item.login.password),
      passwordLength: item.login.password ? item.login.password.length : 0,
      hasTotp: Boolean(item.login.totp),
      faviconHost: item.login.faviconHost || '',
      uris: item.login.uris.map((uri, index) => ({
        index,
        uri,
        host: extractHost(uri),
        openable: validateOpenableUrl(uri).ok
      }))
    };
  }

  if (item.card) {
    detail.card = {
      cardholderName: item.card.cardholderName,
      brand: item.card.brand,
      brandKey: item.card.brandKey,
      hasNumber: Boolean(item.card.number),
      maskedNumber: item.card.maskedNumber,
      expiry: item.card.expiry,
      hasCode: Boolean(item.card.code)
    };
  }

  if (item.identity) {
    detail.identity = {
      fullName: item.identity.fullName,
      username: item.identity.username,
      company: item.identity.company,
      email: item.identity.email,
      phone: item.identity.phone,
      hasSsn: Boolean(item.identity.ssn),
      hasPassportNumber: Boolean(item.identity.passportNumber),
      hasLicenseNumber: Boolean(item.identity.licenseNumber),
      address: item.identity.address
    };
  }

  if (item.sshKey) {
    detail.sshKey = {
      publicKey: item.sshKey.publicKey,
      keyFingerprint: item.sshKey.keyFingerprint,
      hasPrivateKey: Boolean(item.sshKey.privateKey)
    };
  }

  return detail;
}

function getFieldValue(item, fieldKey) {
  if (!item || !fieldKey) return null;
  const key = String(fieldKey);

  if (key === 'notes') {
    return item.notes ? { value: item.notes, sensitive: true, label: '备注' } : null;
  }

  if (item.login) {
    if (key === 'username' && item.login.username) {
      return { value: item.login.username, sensitive: false, label: '用户名' };
    }
    if (key === 'password' && item.login.password) {
      return { value: item.login.password, sensitive: true, label: '密码' };
    }
    if (key.startsWith('uri:')) {
      const idx = Number(key.slice(4));
      const uri = item.login.uris[idx];
      if (uri) return { value: uri, sensitive: false, label: '网址' };
    }
  }

  if (item.card) {
    if (key === 'cardholderName' && item.card.cardholderName) {
      return { value: item.card.cardholderName, sensitive: false, label: '持卡人' };
    }
    if (key === 'cardNumber' && item.card.number) {
      return {
        value: item.card.number,
        displayValue: item.card.formattedNumber,
        sensitive: true,
        label: '卡号'
      };
    }
    if (key === 'cardExpiry' && item.card.expiry) {
      return { value: item.card.expiry, sensitive: false, label: '有效期' };
    }
    if (key === 'cardCode' && item.card.code) {
      return { value: item.card.code, sensitive: true, label: '安全码 CVV' };
    }
    if (key === 'cardBrand' && item.card.brand) {
      return { value: item.card.brand, sensitive: false, label: '卡组织' };
    }
  }

  if (item.identity) {
    const idFields = {
      idFullName: ['fullName', '姓名', false],
      idUsername: ['username', '用户名', false],
      idCompany: ['company', '公司', false],
      idEmail: ['email', '邮箱', false],
      idPhone: ['phone', '电话', false],
      idAddress: ['address', '地址', false],
      idSsn: ['ssn', '社保/身份证号', true],
      idPassport: ['passportNumber', '护照号', true],
      idLicense: ['licenseNumber', '驾照号', true]
    };
    const meta = idFields[key];
    if (meta && item.identity[meta[0]]) {
      return { value: item.identity[meta[0]], sensitive: meta[2], label: meta[1] };
    }
  }

  if (item.sshKey) {
    if (key === 'sshPublicKey' && item.sshKey.publicKey) {
      return { value: item.sshKey.publicKey, sensitive: false, label: '公钥' };
    }
    if (key === 'sshFingerprint' && item.sshKey.keyFingerprint) {
      return { value: item.sshKey.keyFingerprint, sensitive: false, label: '指纹' };
    }
    if (key === 'sshPrivateKey' && item.sshKey.privateKey) {
      return { value: item.sshKey.privateKey, sensitive: true, label: '私钥' };
    }
  }

  if (key.startsWith('custom:')) {
    const idx = Number(key.slice(7));
    const field = item.fields[idx];
    if (field && field.value) {
      return {
        value: field.value,
        sensitive: Boolean(field.hidden),
        label: field.name
      };
    }
  }

  return null;
}

function getPrimaryFieldKey(item) {
  if (!item) return null;
  if (item.type === ITEM_TYPE.LOGIN) {
    if (item.login && item.login.password) return 'password';
    if (item.login && item.login.username) return 'username';
  }
  if (item.type === ITEM_TYPE.CARD) {
    if (item.card && item.card.number) return 'cardNumber';
    if (item.card && item.card.cardholderName) return 'cardholderName';
  }
  if (item.type === ITEM_TYPE.NOTE) {
    if (item.notes) return 'notes';
  }
  if (item.type === ITEM_TYPE.IDENTITY && item.identity) {
    if (item.identity.email) return 'idEmail';
    if (item.identity.phone) return 'idPhone';
    if (item.identity.fullName) return 'idFullName';
  }
  if (item.type === ITEM_TYPE.SSH_KEY && item.sshKey) {
    if (item.sshKey.publicKey) return 'sshPublicKey';
    if (item.sshKey.keyFingerprint) return 'sshFingerprint';
    if (item.sshKey.privateKey) return 'sshPrivateKey';
  }
  if (item.fields && item.fields.length > 0 && item.fields[0].value) {
    return 'custom:0';
  }
  return null;
}

function matchesPinyin(rawText, token) {
  if (!rawText || !token) return false;
  if (!HAS_ASCII_LETTER_RE.test(token) || !HAS_CJK_RE.test(rawText)) return false;
  try {
    return Boolean(PinyinMatch.match(rawText, token));
  } catch (_) {
    return false;
  }
}

function scoreItem(item, tokens) {
  if (!tokens.length) return item.favorite ? 2 : 1;

  const nameLower = item.name.toLowerCase();
  const folderLower = item.folderName.toLowerCase();
  const orgLower = item.organizationName.toLowerCase();
  const notesLower = item.notes.toLowerCase();
  const userLower = item.login ? item.login.username.toLowerCase() : '';
  const urisLower = item.login ? item.login.uris.map((u) => u.toLowerCase()).join(' ') : '';
  const cardMetaRaw = item.card
    ? `${item.card.brand} ${item.card.cardholderName} ${item.card.last4}`
    : '';
  const cardMeta = cardMetaRaw.toLowerCase();
  const idMetaRaw = item.identity
    ? `${item.identity.fullName} ${item.identity.email} ${item.identity.phone} ${item.identity.company}`
    : '';
  const idMeta = idMetaRaw.toLowerCase();
  const sshMeta = item.sshKey
    ? `${item.sshKey.keyFingerprint} ${item.sshKey.publicKey}`.toLowerCase()
    : '';
  const customMetaRaw = item.fields
    .map((f) => (f.hidden ? f.name : `${f.name} ${f.value}`))
    .join(' ');
  const customMeta = customMetaRaw.toLowerCase();

  let score = 0;
  for (const token of tokens) {
    let matched = 0;
    if (nameLower === token) matched = Math.max(matched, 100);
    else if (nameLower.startsWith(token)) matched = Math.max(matched, 70);
    else if (nameLower.includes(token)) matched = Math.max(matched, 45);
    else if (matchesPinyin(item.name, token)) matched = Math.max(matched, 42);

    if (urisLower.includes(token)) matched = Math.max(matched, 40);
    if (userLower.includes(token)) matched = Math.max(matched, 35);
    if (cardMeta.includes(token) || matchesPinyin(cardMetaRaw, token)) matched = Math.max(matched, 35);
    if (idMeta.includes(token) || matchesPinyin(idMetaRaw, token)) matched = Math.max(matched, 30);
    if (sshMeta.includes(token)) matched = Math.max(matched, 30);
    if (customMeta.includes(token) || matchesPinyin(customMetaRaw, token)) matched = Math.max(matched, 25);
    if (
      folderLower.includes(token) ||
      orgLower.includes(token) ||
      matchesPinyin(item.folderName, token) ||
      matchesPinyin(item.organizationName, token)
    ) {
      matched = Math.max(matched, 20);
    }
    if (notesLower.includes(token) || matchesPinyin(item.notes, token)) matched = Math.max(matched, 10);

    if (matched === 0) return 0;
    score += matched;
  }

  if (item.favorite) score += 5;
  return score;
}

function searchItems(items, options = {}) {
  const category = String(options.category || 'all').toLowerCase();
  const folderId = options.folderId || '';
  const query = String(options.query || '').trim().toLowerCase();
  const tokens = query ? query.split(/\s+/).filter(Boolean) : [];
  const recents = options.recents && typeof options.recents === 'object' ? options.recents : {};

  const matched = [];
  for (const item of items) {
    if (category === 'favorite' && !item.favorite) continue;
    if (category === 'login' && item.type !== ITEM_TYPE.LOGIN) continue;
    if (category === 'card' && item.type !== ITEM_TYPE.CARD) continue;
    if (category === 'note' && item.type !== ITEM_TYPE.NOTE) continue;
    if (category === 'identity' && item.type !== ITEM_TYPE.IDENTITY) continue;
    if (category === 'ssh' && item.type !== ITEM_TYPE.SSH_KEY) continue;
    if (folderId === '__none__') {
      if (item.folderId) continue;
    } else if (folderId && item.folderId !== folderId) {
      continue;
    }

    const score = scoreItem(item, tokens);
    if (score > 0) {
      const recentMeta = recents[item.id];
      const lastUsedAt = recentMeta && recentMeta.lastUsedAt ? Number(recentMeta.lastUsedAt) : 0;
      matched.push({ item, score, lastUsedAt });
    }
  }

  if (tokens.length > 0) {
    matched.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.lastUsedAt !== a.lastUsedAt) return b.lastUsedAt - a.lastUsedAt;
      if (a.item.favorite !== b.item.favorite) return a.item.favorite ? -1 : 1;
      return a.item.name.localeCompare(b.item.name, 'zh-CN');
    });
  } else {
    // 无搜索词时：收藏优先 -> 最近使用按时间倒序 -> 其余按名称排序
    matched.sort((a, b) => {
      if (a.item.favorite !== b.item.favorite) return a.item.favorite ? -1 : 1;
      const aRecent = a.lastUsedAt > 0;
      const bRecent = b.lastUsedAt > 0;
      if (aRecent !== bRecent) return aRecent ? -1 : 1;
      if (aRecent && bRecent && b.lastUsedAt !== a.lastUsedAt) return b.lastUsedAt - a.lastUsedAt;
      return a.item.name.localeCompare(b.item.name, 'zh-CN');
    });
  }

  return matched.map((entry) => entry.item);
}

module.exports = {
  ITEM_TYPE,
  FIELD_TYPE,
  maskCardNumber,
  formatCardNumber,
  formatCardExpiry,
  extractFaviconHost,
  detectCardBrand,
  decryptVaultPayload,
  toSummary,
  toDetail,
  getFieldValue,
  getPrimaryFieldKey,
  searchItems
};
