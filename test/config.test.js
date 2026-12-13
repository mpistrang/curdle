import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collabUrlFor } from '../public/js/config.js';

test('local and private LAN hosts use port 3001 on the same host', () => {
  for (const host of ['localhost', '127.0.0.1', '10.0.0.5', '192.168.1.20', '172.16.0.1', '172.31.9.9']) {
    assert.equal(collabUrlFor(host), `http://${host}:3001`);
  }
});

test('public hosts use the hosted server', () => {
  for (const host of ['curdle.example.com', '172.15.0.1', '172.32.0.1', '8.8.8.8', '']) {
    assert.equal(collabUrlFor(host), 'https://curdle-collab.onrender.com');
  }
});
