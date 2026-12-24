// Run with node --test tests/update-check.test.cjs. No network or Jellyfin instance required.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { webcrypto, createHash } = require('node:crypto');
const digest = data => createHash('sha256').update(data).digest('hex');

const installer = fs.readFileSync(path.join(__dirname, '..', 'kefinTweaks-plugin.js'), 'utf8');
const root = '/web/KefinTweaks/';
const sha = '1234567890abcdef'.repeat(2) + '12345678';
const cdn = 'https://cdn.jsdelivr.net/gh/ranaldsgift/KefinTweaks@';
const repo = 'https://api.github.com/repos/ranaldsgift/KefinTweaks';
const tag = 'v0.5.3';

function harness({
    marker = sha, status = 'identical', fail, source = root, resolved = source, base = sha,
    installed = {}, reference, releaseDigest, graph = {}, main = 'ahead', noCrypto = false, oldTag
} = {}) {
    const originals = { 'injector.js': 'original', 'kefinTweaks-plugin.js': 'installer', 'scripts/test.css': 'body {}' };
    const files = { ...originals, ...installed };
    const manifest = reference || { schema: 1, revision: sha,
        files: Object.fromEntries(Object.entries(originals).map(([name, data]) => [name, digest(data)])) };
    if (oldTag) manifest.tag = oldTag;
    const body = JSON.stringify(manifest);
    const assets = releaseDigest ? [{ name: 'kefinTweaks-manifest.json',
        digest: releaseDigest === true ? 'sha256:' + digest(body) : releaseDigest }] : [];
    const config = { kefinTweaksRoot: source, kefinTweaksRootResolved: resolved };
    const calls = [], prompts = [], writes = [];
    const window = { KefinTweaksConfig: config };
    const js = installer.replace('    // Initialize when DOM is ready', `
        window.check = checkPinnedVersionUpdate;
        showPinnedVersionUpdateToast = async (_, version) => prompts.push(version);
        persistConfigFromUpdateCheck = async cfg => writes.push([cfg.updateState.latestVersion, cfg.updateState.dismissed].join('/'));
        // Initialize when DOM is ready`);
    vm.runInNewContext(js, {
        window, URL, prompts, writes, TextDecoder, crypto: noCrypto ? undefined : webcrypto,
        document: { baseURI: 'https://media.example/web/index.html', readyState: 'loading', addEventListener() {} },
        console: { log() {}, warn() {} },
        async fetch(input, options) {
            const url = String(input);
            calls.push({ url, options });
            if (fail && url.includes(fail)) return { ok: false, status: 404 };
            if (url.endsWith('kefinTweaks-revision.txt')) return { ok: true, text: async () => marker };
            if (url.endsWith('kefinTweaks-manifest.json')) return new Response(body);
            for (const [name, data] of Object.entries(files)) {
                if (url.endsWith('/' + name)) return new Response(data);
            }
            if (oldTag && url === repo + '/releases/tags/' + oldTag) {
                return { ok: true, json: async () => ({ tag_name: oldTag, assets }) };
            }
            if (url === repo + '/releases/latest') {
                return { ok: true, json: async () => ({ tag_name: tag, assets: oldTag ? [] : assets }) };
            }
            if (url.startsWith(repo + '/compare/')) {
                if (status === 'offline') throw new Error('network unavailable');
                return { ok: true, json: async () => ({
                    status: url.includes('...main?') ? main : status, base_commit: { sha: base }, ...graph
                }) };
            }
            throw new Error('Unexpected request: ' + url);
        }
    });
    return { ...window.KefinTweaksInstaller, config, calls, prompts, writes, check: window.check };
}

for (const status of ['identical', 'behind', 'diverged', 'offline', 'unexpected', null]) {
    test('no update for a release whose status is ' + status, async () => {
        const h = harness({ status });
        h.config.updateState = { latestVersion: tag, dismissed: false };
        assert.equal((await h.isUpdateAvailable()).available, false);
        assert.equal(h.calls[2].url, repo + '/compare/' + sha + '...' + tag + '?per_page=1');
        await h.check();
        await h.showUpdateAvailablePrompt(h.config, tag);
        assert.deepEqual(h.prompts, []);
        assert.deepEqual(h.writes, []);
    });
}

test('only a newer release prompts, dismissal hides the toast but not the badge', async () => {
    const h = harness({ source: '/web/KefinTweaks', marker: sha.toUpperCase() + '\n', status: 'ahead' });
    await h.check();
    assert.equal(h.calls[0].url, 'https://media.example/web/KefinTweaks/kefinTweaks-revision.txt');
    assert.equal(h.calls[0].options.cache, 'no-cache');
    assert.equal(h.calls[2].url, repo + '/compare/' + sha + '...' + tag + '?per_page=1');
    assert.equal(h.calls.filter(c => c.url.endsWith('manifest.json')).length, 1);
    assert.deepEqual(h.prompts, [tag]);
    assert.deepEqual(h.writes, [tag + '/false']);
    assert.equal(h.getInstalledVersionLabel(), 'Custom (1234567)');
    h.config.updateState.dismissed = true;
    await h.check();
    assert.equal(h.calls.filter(c => c.url.endsWith('manifest.json')).length, 1, 'no second scan on dismissal');
    assert.deepEqual(h.prompts, [tag]);
    assert.equal((await h.isUpdateAvailable()).available, true);
    await h.showUpdateAvailablePrompt(h.config, tag);
    assert.deepEqual(h.prompts, [tag, tag]);
});

test('only a confirmed matching commit can label a custom install with the release tag', async () => {
    const current = harness();
    assert.equal(current.getInstalledVersionLabel(), 'Custom');
    await current.check();
    assert.equal(current.getInstalledVersionLabel(), 'Custom (v0.5.3)');
    assert.equal(current.getInstalledVersionLabel({ kefinTweaksRoot: '/another/' }), 'Custom');
    const mismatch = harness({ status: 'ahead', base: 'b'.repeat(40) });
    assert.equal((await mismatch.isUpdateAvailable()).available, false);
    assert.equal(mismatch.getInstalledVersionLabel(), 'Custom');
});

test('unversioned roots and non-revision responses do not send data to GitHub', async () => {
    for (const marker of ['', '$Format:%H$', 'abc1234', '<html>login</html>', 'v0.5.2', sha + '/other']) {
        const h = harness({ marker, status: 'ahead', source: 'https://static.example/kt/' });
        await h.check();
        assert.deepEqual(h.calls.map(c => c.url), ['https://static.example/kt/kefinTweaks-revision.txt']);
        assert.deepEqual(h.prompts, []);
        assert.equal(h.config.updateState, undefined);
    }
});

test('unavailable revision, release or comparison never becomes an update', async () => {
    for (const fail of ['revision.txt', 'releases/latest', '/compare/']) {
        const h = harness({ fail, status: 'ahead' });
        assert.equal((await h.isUpdateAvailable()).available, false);
        await h.check();
        assert.deepEqual(h.prompts, []);
        assert.deepEqual(h.writes, []);
    }
});

test('use official pins or the resolved commit, never the current branch tip', async () => {
    for (const ref of ['v0.5', 'v0.5.0.1', 'v0.5.2', sha, 'main', 'experimental']) {
        const h = harness({ source: cdn + ref + '/', resolved: cdn + sha + '/', status: 'ahead' });
        assert.equal((await h.isUpdateAvailable()).available, true);
        const base = ref.startsWith('v') ? ref : sha;
        assert.deepEqual(h.calls.map(c => c.url),
            [repo + '/releases/latest', repo + '/compare/' + base + '...' + tag + '?per_page=1']);
    }
    const current = harness({ source: cdn + tag + '/' });
    assert.equal((await current.isUpdateAvailable()).available, false);
    assert.equal(current.calls.length, 1);
    for (const source of ['', cdn + 'latest/', cdn + 'main/']) {
        const h = harness({ source });
        assert.equal((await h.isUpdateAvailable()).available, false);
        assert.equal(h.calls.length, 0);
    }
});

test('settings hashes the runtime files and verifies the published manifest digest', async () => {
    const h = harness({ releaseDigest: true });
    const result = await h.isUpdateAvailable();
    assert.equal(result.status, 'Up to date');
    assert.equal(result.verification.published, true);
    assert.equal(result.verification.count, 3);
    assert.equal(h.calls.filter(c => c.url.endsWith('.js') || c.url.endsWith('.css')).length, 3);
    const invalid = harness({ releaseDigest: 'sha256:' + '0'.repeat(64) });
    assert.equal((await invalid.isUpdateAvailable()).status, 'Unable to verify');
    assert.equal(invalid.calls.some(c => c.url.endsWith('.js')), false);
});

test('compare an older installation to its own published checksums', async () => {
    const h = harness({ status: 'ahead', oldTag: 'v0.5.2', releaseDigest: true });
    const result = await h.isUpdateAvailable();
    assert.equal(result.status, 'Update available');
    assert.equal(result.verification.published, true);
    assert.ok(h.calls.some(c => c.url === repo + '/releases/tags/v0.5.2'));
});

test('changed or missing assets are reported without inferring an update', async () => {
    for (const opts of [{ installed: { 'injector.js': 'edited' } }, { fail: '/injector.js' }]) {
        const result = await harness(opts).isUpdateAvailable();
        assert.equal(result.status, 'Locally modified');
        assert.equal(result.available, false);
        assert.deepEqual([...result.verification.changed], ['injector.js']);
    }
});

test('a divergent fork shows both local edits and an upstream release', async () => {
    const h = harness({ status: 'diverged', graph: { ahead_by: 2, behind_by: 3, merge_base_commit: { sha: 'c'.repeat(40) } } });
    const result = await h.isUpdateAvailable();
    assert.equal(result.status, 'Locally modified');
    assert.equal(result.available, true);
    await h.check();
    assert.deepEqual(h.prompts, [tag]);
});

test('local edits cannot hide an upgrade, and an upstream development build is not a fork', async () => {
    const edited = await harness({ status: 'ahead', installed: { 'scripts/test.css': 'custom' } }).isUpdateAvailable();
    assert.equal(edited.available, true);
    assert.equal(edited.status, 'Locally modified');
    assert.equal((await harness({ status: 'ahead' }).isUpdateAvailable()).status, 'Update available');
    assert.equal((await harness({ status: 'behind' }).isUpdateAvailable()).status, 'Up to date');
    assert.equal((await harness({ status: 'behind', main: 'behind' }).isUpdateAvailable()).status, 'Locally modified');
});

test('no trust in missing, unbound or unsafe manifests', async () => {
    const required = { 'injector.js': digest('a'), 'kefinTweaks-plugin.js': digest('b') };
    for (const opts of [
        { noCrypto: true }, { fail: 'manifest.json' }, { reference: {} },
        { reference: { schema: 1, revision: 'a'.repeat(40), files: required } },
        ...['../x.js', '//other.example/x.js', 'scripts/../x.js', 'scripts/%2e%2e/x.js', 'config/secret.js', 'private.xml']
            .map(name => ({ reference: { schema: 1, revision: sha, files: { ...required, [name]: digest('a') } } }))
    ]) {
        const h = harness(opts);
        assert.equal((await h.isUpdateAvailable()).status, 'Unable to verify');
        assert.equal(h.calls.some(c => c.url.endsWith('.js')), false);
    }
});

test('the settings label and badge show local edits and pending upstream changes together', async () => {
    const h = harness({ status: 'ahead', installed: { 'injector.js': 'edited' } });
    const label = {};
    const badge = {
        dataset: {}, isConnected: true, hidden: true, addEventListener() {},
        classList: { add() {} }, parentElement: { querySelector: () => label }
    };
    await h.wireUpdateAvailableBadge(badge);
    assert.match(label.textContent, /Locally modified/);
    assert.match(label.title, /injector\.js/);
    assert.equal(badge.hidden, false);
    assert.equal(badge.textContent, 'Update available');
});

test('a login check for a matching revision skips file reads, and an unknown revision stays quiet', async () => {
    const current = harness();
    await current.check();
    assert.equal(current.calls.length, 3);
    const unknown = harness({ status: 'ahead', fail: 'manifest.json' });
    await unknown.check();
    assert.equal((await unknown.isUpdateAvailable()).status, 'Unable to verify');
    assert.deepEqual(unknown.prompts, []);
    assert.deepEqual(unknown.writes, []);
});
