// Run with node --test tests/update-check.test.cjs. No network or Jellyfin instance required.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const installer = fs.readFileSync(path.join(__dirname, '..', 'kefinTweaks-plugin.js'), 'utf8');
const root = '/web/KefinTweaks/';
const sha = '1234567890abcdef'.repeat(2) + '12345678';
const cdn = 'https://cdn.jsdelivr.net/gh/ranaldsgift/KefinTweaks@';
const repo = 'https://api.github.com/repos/ranaldsgift/KefinTweaks';
const tag = 'v0.5.3';

function harness({ marker = sha, status = 'identical', fail, source = root, resolved = source, base = sha } = {}) {
    const config = { kefinTweaksRoot: source, kefinTweaksRootResolved: resolved };
    const calls = [], prompts = [], writes = [];
    const window = { KefinTweaksConfig: config };
    const js = installer.replace('    // Initialize when DOM is ready', `
        window.check = checkPinnedVersionUpdate;
        showPinnedVersionUpdateToast = async (_, version) => prompts.push(version);
        persistConfigFromUpdateCheck = async cfg => writes.push([cfg.updateState.latestVersion, cfg.updateState.dismissed].join('/'));
        // Initialize when DOM is ready`);
    vm.runInNewContext(js, {
        window, URL, prompts, writes,
        document: { baseURI: 'https://media.example/web/index.html', readyState: 'loading', addEventListener() {} },
        console: { log() {}, warn() {} },
        async fetch(input, options) {
            const url = String(input);
            calls.push({ url, options });
            if (fail && url.includes(fail)) return { ok: false, status: 404 };
            if (url.endsWith('kefinTweaks-revision.txt')) return { ok: true, text: async () => marker };
            if (url === repo + '/releases/latest') return { ok: true, json: async () => ({ tag_name: tag }) };
            if (url.startsWith(repo + '/compare/')) {
                if (status === 'offline') throw new Error('network unavailable');
                return { ok: true, json: async () => ({ status, base_commit: { sha: base } }) };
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
    assert.deepEqual(h.prompts, [tag]);
    assert.deepEqual(h.writes, [tag + '/false']);
    assert.equal(h.getInstalledVersionLabel(), 'Custom (1234567)');
    h.config.updateState.dismissed = true;
    await h.check();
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
