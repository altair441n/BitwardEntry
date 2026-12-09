'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  isLocalOrPrivateHost,
  validateServerConfig,
  validateEmail,
  validateApiKey,
  validateOpenableUrl
} = require('../src/core/security');

describe('security validations', () => {
  it('identifies local and private hosts accurately', () => {
    assert.equal(isLocalOrPrivateHost('localhost'), true);
    assert.equal(isLocalOrPrivateHost('127.0.0.1'), true);
    assert.equal(isLocalOrPrivateHost('192.168.1.10'), true);
    assert.equal(isLocalOrPrivateHost('10.0.0.5'), true);
    assert.equal(isLocalOrPrivateHost('172.16.0.1'), true);
    assert.equal(isLocalOrPrivateHost('nas.local'), true);
    assert.equal(isLocalOrPrivateHost('vault.bitwarden.com'), false);
    assert.equal(isLocalOrPrivateHost('8.8.8.8'), false);
  });

  it('resolves US, EU and self-hosted server endpoints', () => {
    const us = validateServerConfig({ serverType: 'us' });
    assert.equal(us.ok, true);
    assert.equal(us.config.apiBase, 'https://api.bitwarden.com');
    assert.equal(us.config.identityBase, 'https://identity.bitwarden.com');

    const eu = validateServerConfig({ serverType: 'eu' });
    assert.equal(eu.ok, true);
    assert.equal(eu.config.webVault, 'https://vault.bitwarden.eu');

    const self = validateServerConfig({
      serverType: 'self',
      serverUrl: 'https://vault.example.com/bw///'
    });
    assert.equal(self.ok, true);
    assert.equal(self.config.apiBase, 'https://vault.example.com/bw/api');
    assert.equal(self.config.identityBase, 'https://vault.example.com/bw/identity');
  });

  it('enforces HTTPS on public hosts and allows opt-in HTTP only on private hosts', () => {
    const publicHttp = validateServerConfig({
      serverType: 'self',
      serverUrl: 'http://vault.example.com',
      allowInsecureLocalHttp: true
    });
    assert.equal(publicHttp.ok, false);

    const localHttpDenied = validateServerConfig({
      serverType: 'self',
      serverUrl: 'http://192.168.1.5:8080',
      allowInsecureLocalHttp: false
    });
    assert.equal(localHttpDenied.ok, false);

    const localHttpAllowed = validateServerConfig({
      serverType: 'self',
      serverUrl: 'http://192.168.1.5:8080',
      allowInsecureLocalHttp: true
    });
    assert.equal(localHttpAllowed.ok, true);
    assert.equal(localHttpAllowed.config.allowInsecureLocalHttp, true);

    const embeddedCreds = validateServerConfig({
      serverType: 'self',
      serverUrl: 'https://user:pass@vault.example.com'
    });
    assert.equal(embeddedCreds.ok, false);
  });

  it('blocks unsafe schemes in openable URLs and normalizes bare domains', () => {
    assert.equal(validateOpenableUrl('https://github.com/login').ok, true);
    assert.equal(validateOpenableUrl('github.com/settings').url, 'https://github.com/settings');
    assert.equal(validateOpenableUrl('javascript:alert(1)').ok, false);
    assert.equal(validateOpenableUrl('file:///etc/passwd').ok, false);
    assert.equal(validateOpenableUrl('data:text/html,hi').ok, false);
    assert.equal(validateOpenableUrl('androidapp://com.example').ok, false);
  });

  it('validates email and API key format', () => {
    assert.deepEqual(validateEmail(' User@Example.COM '), { ok: true, email: 'user@example.com' });
    assert.equal(validateEmail('not-an-email').ok, false);
    assert.equal(validateApiKey('user.abc-123', 'secret_xyz').ok, true);
    assert.equal(validateApiKey('user bad', 'secret').ok, false);
  });
});
