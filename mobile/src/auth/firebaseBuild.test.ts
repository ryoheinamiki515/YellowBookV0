import test from 'node:test';
import assert from 'node:assert/strict';
const configure = require('../../app.config.js');
const config = require('../../app.json').expo;
test('Auth0 builds stay intact, native builds need matching configuration and local builds cannot ship', () => {
    const env = process.env;
    try {
        process.env = { NODE_ENV: 'test' };
        assert.equal(configure({ config }), config);
        process.env.YB_FIREBASE_LOCAL = '1';
        assert.throws(() => configure({ config }), /project_id/i);
        process.env.YB_FIREBASE_PROJECT_ID = 'demo-yellowbook';
        assert.equal(configure({ config }).extra.firebaseAuth.local, true);
        process.env.NODE_ENV = 'production';
        assert.throws(() => configure({ config }), /simulator/);
        delete process.env.YB_FIREBASE_LOCAL;
        process.env.YB_FIREBASE_NATIVE = '1';
        process.env.EXPO_PUBLIC_API_BASE_URL = 'http://bad.invalid';
        assert.throws(() => configure({ config }), /HTTPS/);
        process.env.EXPO_PUBLIC_API_BASE_URL = 'https://example.invalid';
        const app = configure({ config });
        assert.equal(app.extra.firebaseAuth.apiUrl, 'https://example.invalid');
        assert.equal(app.extra.firebaseAuth.local, false);
        assert.equal(app.updates.enabled, false);
        assert.notDeepEqual(app.runtimeVersion, config.runtimeVersion);
    } finally { process.env = env; }
});
