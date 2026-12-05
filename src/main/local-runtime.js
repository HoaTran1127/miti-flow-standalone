'use strict';

function localProfile(saved, user, randomUUID) {
  if (saved) return saved;
  const u = user && typeof user === 'object' ? user : {};
  return {
    id: u.uuid || randomUUID(),
    email: 'local@localhost',
    firstName: u.firstName || 'MiTi',
    lastName: u.lastName || 'Local',
    createdAt: new Date().toISOString(),
  };
}

function createLocalProvider({ readProfile, activate, registerListeners }) {
  const identity = () => {
    const p = readProfile();
    return { id: p.id, email: p.email, avatarUrl: null };
  };
  const session = () => ({ accessToken: 'miti-local-only', identity: identity() });
  return {
    id: 'local',
    setupListeners(handlers) {
      if (typeof registerListeners === 'function') registerListeners(handlers);
      if (typeof activate === 'function') activate(session());
    },
    teardownListeners() {},
    async setSession() {
      return { identity: null, error: { message: 'Remote sign-in is unavailable in local mode' } };
    },
    async handleSetSessionResponse() {},
    async getSessionCached() { return session(); },
    async getAccessToken() { return session().accessToken; },
    async getUser() { return identity(); },
    async refreshSession() { return session(); },
    async signOutAndResetDB() { return false; },
    forceReAuth() {},
    stopDeviceCodeAuth() {},
    matchesActiveDeviceCode() { return false; },
    async getAuthStateSnapshot() {
      return { provider: 'local', hasAccessToken: true, hasRefreshToken: false };
    },
    async clearAuthSessionLocal() {},
    catchUpRefreshIfExpiringSoon() {},
  };
}

function isLocalApiUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'http:' && u.hostname === '127.0.0.1' && u.port === '18620' && !u.username && !u.password;
  } catch {
    return false;
  }
}

function isLocalApiRequest(headers) {
  const host = headers && headers.host;
  if (typeof host !== 'string' || !['127.0.0.1:18620', 'localhost:18620'].includes(host.toLowerCase())) return false;
  if (Object.hasOwn(headers, 'origin') && !['http://127.0.0.1:18620', 'http://localhost:18620'].includes(headers.origin)) return false;
  const site = headers['sec-fetch-site'];
  return site === undefined || (typeof site === 'string' && site.toLowerCase() !== 'cross-site');
}

module.exports = { localProfile, createLocalProvider, isLocalApiUrl, isLocalApiRequest };
