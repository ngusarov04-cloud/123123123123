'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const parseByteRange = require('../byte-range.js');

test('byte ranges support bounded, open-ended, and suffix requests', () => {
  assert.deepEqual(parseByteRange('bytes=2-5', 10), { start: 2, end: 5, status: 206 });
  assert.deepEqual(parseByteRange('bytes=7-', 10), { start: 7, end: 9, status: 206 });
  assert.deepEqual(parseByteRange('bytes=-4', 10), { start: 6, end: 9, status: 206 });
  assert.deepEqual(parseByteRange('bytes=-20', 10), { start: 0, end: 9, status: 206 });
  assert.deepEqual(parseByteRange('', 10), { start: 0, end: 9, status: 200 });
});

test('unsatisfiable and unsupported byte ranges are rejected', () => {
  for (const header of ['bytes=10-', 'bytes=5-3', 'bytes=-0', 'bytes=0-1,4-5', 'items=0-1', 'bytes=-']) {
    assert.equal(parseByteRange(header, 10), null, header);
  }
  assert.equal(parseByteRange('bytes=0-', 0), null);
});
