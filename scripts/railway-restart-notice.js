'use strict';

const https = require('node:https');

const token = String(process.env.RESTART_NOTICE_TOKEN || '').trim();
const domain = String(process.env.RAILWAY_PUBLIC_DOMAIN || '').trim();

if (token.length < 32) {
  console.error('RESTART_NOTICE_TOKEN must be configured in Railway Variables and contain at least 32 characters.');
  process.exitCode = 1;
} else if (!domain) {
  console.error('RAILWAY_PUBLIC_DOMAIN is unavailable; cannot send the pre-deploy restart notice.');
  process.exitCode = 1;
} else {
  const endpoint = new URL('/api/deploy/restart-notice', `https://${domain}`);
  const request = https.request(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    timeout: 10000
  }, response => {
    response.resume();
    if (response.statusCode === 200) {
      console.log('Players were notified about the technical restart.');
    } else if (response.statusCode === 404) {
      console.warn('The active deployment does not support restart notices yet; skipping this first pre-deploy notice.');
    } else {
      console.error(`The restart notice endpoint returned HTTP ${response.statusCode}.`);
      process.exitCode = 1;
    }
  });

  request.on('timeout', () => request.destroy(new Error('Restart notice request timed out.')));
  request.on('error', error => {
    console.error(`Could not send the pre-deploy restart notice: ${error.message}`);
    process.exitCode = 1;
  });
  request.end();
}
