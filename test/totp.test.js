'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { generateTotp } = require('../src/core/totp');

// RFC 6238 官方测试向量（ASCII "12345678901234567890" -> Base32: GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ）
const RFC_SECRET_B32 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

describe('TOTP generator (RFC 6238 & Steam)', () => {
  it('matches RFC 6238 SHA-1 test vectors', () => {
    const res1 = generateTotp(`otpauth://totp/Test?secret=${RFC_SECRET_B32}&digits=8&period=30`, 59 * 1000);
    assert.equal(res1.code, '94287082');
    assert.equal(res1.remaining, 1);

    const res2 = generateTotp(
      `otpauth://totp/Test?secret=${RFC_SECRET_B32}&digits=8&period=30`,
      1111111109 * 1000
    );
    assert.equal(res2.code, '07081804');
  });

  it('handles raw Base32 secrets with spaces and lowercase', () => {
    const res = generateTotp('gezd gnbv gy3t qojq gezd gnbv gy3t qojq', 59 * 1000);
    assert.equal(res.code, '287082');
    assert.equal(res.digits, 6);
    assert.equal(res.period, 30);
  });

  it('generates 5-character Steam Guard codes', () => {
    const res = generateTotp(`steam://${RFC_SECRET_B32}`, 59 * 1000);
    assert.equal(res.isSteam, true);
    assert.equal(res.code.length, 5);
    assert.match(res.code, /^[23456789BCDFGHJKMNPQRTVWXY]{5}$/);
  });
});
