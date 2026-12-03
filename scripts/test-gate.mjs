// Proves the owner-controlled activation gate: a server the owner has not
// switched on must be inert on both sides, and only the owner can change that.
//
// Usage: node scripts/test-gate.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store, DEFAULT_GUILD_CONFIG } from '../src/store.js';
import {
  activateGuild,
  deactivateGuild,
  isOwner,
  licenseState,
  pendingRequestFor,
  requestActivation,
} from '../src/licensing.js';
import * as view from '../src/dashboard/render.js';
import * as licenseView from '../src/dashboard/renderLicense.js';

const dir = mkdtempSync(path.join(tmpdir(), 'prism-gate-'));
const store = new Store(path.join(dir, 'data.json')).load();
const guildId = '123456789012345678';

try {
  // 1. A freshly invited server is off, and has no way to turn itself on.
  const config = store.getGuild(guildId);
  assert.equal(licenseState(config).active, false, 'new server must start inactive');
  assert.equal(
    typeof store.createLicenseKey,
    'undefined',
    'self-service keys must not exist anywhere in the store',
  );

  // 2. A manager can ask. Asking must not activate.
  const request = requestActivation(store, guildId, {
    userId: '111111111111111111',
    userTag: 'manager',
    note: 'please',
  });
  assert.equal(store.getGuild(guildId).license.status, 'inactive', 'a request must not activate');
  assert.equal(pendingRequestFor(store, guildId)?.id, request.id, 'pending request is findable');

  // A second ask reuses the open request instead of piling up.
  const again = requestActivation(store, guildId, { userId: '1', userTag: 'manager' });
  assert.equal(again.id, request.id, 'duplicate requests are collapsed');

  // 3. The locked page is what a non-owner sees: no feature links, one action.
  const locked = licenseView.lockedPage({
    user: { id: '1', username: 'manager' },
    guild: { id: guildId, name: 'Test' },
    license: licenseState(config),
    pendingRequest: null,
    isOwnerView: false,
  });
  for (const leak of ['/g/' + guildId + '/modules', '/g/' + guildId + '/moderation', '/g/' + guildId + '/logs']) {
    assert.ok(!locked.includes(leak), `locked page must not link to ${leak}`);
  }
  assert.ok(locked.includes(`/g/${guildId}/request`), 'locked page offers the request form');
  assert.ok(!/insufficient|''/.test(locked), 'sanity');

  // 4. Only the owner check passes for the owner id.
  assert.equal(isOwner('42', '42'), true);
  assert.equal(isOwner('42', '43'), false);
  assert.equal(isOwner('', '42'), false);
  assert.equal(isOwner(undefined, undefined), false);

  // 5. Owner activation turns it on, deactivation turns it off and is not expiry.
  activateGuild(store, guildId, { actorId: '42', actorTag: 'owner', source: 'admin-panel', days: 30 });
  assert.equal(licenseState(store.getGuild(guildId)).active, true, 'owner activation works');
  deactivateGuild(store, guildId, { actorId: '42', actorTag: 'owner' });
  assert.equal(licenseState(store.getGuild(guildId)).active, false, 'deactivation works');

  // 6. Expiry is reported as expired, not silently inactive.
  store.getGuild(guildId).license = { status: 'active', expiresAt: Date.now() - 1000 };
  const expired = licenseState(store.getGuild(guildId));
  assert.equal(expired.active, false);
  assert.equal(expired.status, 'expired');

  // 7. The active dashboard pages require activation in their route list.
  const server = await import('node:fs').then((fs) =>
    fs.readFileSync('src/dashboard/server.js', 'utf8'),
  );
  for (const route of ['/g/:id/modules', '/g/:id/moderation', '/g/:id/username', '/g/:id/community', '/g/:id/logs']) {
    const line = server.split('\n').find((l) => l.includes(`app.get('${route}'`));
    assert.ok(line, `${route} exists`);
    assert.ok(line.includes('requireLicense'), `${route} must be gated by requireLicense`);
  }
  // The overview must be gated too.
  const overview = server.split('\n').find((l) => l.includes("app.get('/g/:id'"));
  assert.ok(overview.includes('requireLicense'), 'overview must be gated');
  // There must be no route that can activate a server for a non-owner.
  assert.ok(!server.includes("app.post('/g/:id/activate'"), 'no manager-side activate route');
  assert.ok(!/redeemKey/.test(server), 'no key redemption route');

  // 8. Cases stay reachable so the privacy promise holds, and are not a feature.
  const casesRoute = server.split('\n').find((l) => l.includes("app.get('/g/:id/cases'"));
  assert.ok(casesRoute, 'cases route exists');
  assert.ok(!casesRoute.includes('requireLicense'), 'case history remains reachable');

  // 9. Bot-side default is off, so a new guild is inert before any owner action.
  assert.equal(DEFAULT_GUILD_CONFIG.license.status, 'inactive');

  console.log('ok: server starts inactive and cannot activate itself');
  console.log('ok: requests do not activate; duplicates collapse');
  console.log('ok: locked page hides features and offers one action');
  console.log('ok: only the owner id passes the owner check');
  console.log('ok: activation, deactivation and expiry are distinct');
  console.log('ok: feature routes are gated, no manager activate route, cases stay open');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
