// Run with node --test tests/update-check.test.cjs
const assert = require('node:assert/strict');
const { describe, test } = require('node:test');
const { fixture, revision, tag, cdn, urls, sha256 } = require('./helpers/update-check.cjs');

describe('Self-hosted update notifications', () => {
    test('a saved notification cannot trigger another prompt after a manual upgrade', async t => {
        const app = fixture(t);
        app.config.updateState = { latestVersion: tag, dismissed: false };

        await app.checkOnLogin();
        assert.equal((await app.isUpdateAvailable()).available, false);
        await app.showUpdateAvailablePrompt();

        assert.deepEqual(app.prompts, []);
        assert.deepEqual(app.saves, []);
    });

    test('a matching version stays quiet on the first check with no saved state', async t => {
        const app = fixture(t);

        await app.checkOnLogin();
        assert.deepEqual(app.prompts, []);
        assert.deepEqual(app.saves, []);
        assert.equal((await app.isUpdateAvailable()).available, false);
    });

    test('a matching installation skips file verification on login', async t => {
        const app = fixture(t);
        await app.checkOnLogin();

        assert.deepEqual(app.requestedUrls(), [urls.marker, urls.latest, urls.compare()]);
    });

    test('dismissal suppresses automatic prompts but leaves a real update accessible', async t => {
        const app = fixture(t, { status: 'ahead' });
        await app.checkOnLogin();
        assert.equal(app.prompts[0].message, `KefinTweaks ${tag} is available!`);
        assert.equal(app.getInstalledVersionLabel(), 'Custom (1234567)');

        await app.prompts[0].buttons.Dismiss();
        await app.checkOnLogin();

        assert.deepEqual(app.saves, [
            { latestVersion: tag, dismissed: false },
            { latestVersion: tag, dismissed: true }
        ]);
        assert.equal(app.prompts.length, 1);
        const scans = app.requestedUrls().filter(url => url === urls.manifest);
        assert.equal(scans.length, 1);
        assert.equal((await app.isUpdateAvailable()).available, true);

        await app.showUpdateAvailablePrompt();
        assert.equal(app.prompts.length, 2);
    });

    test('reviewing a release preserves the custom source', async t => {
        const app = fixture(t, { status: 'ahead' });
        const originalRoot = app.config.kefinTweaksRoot;
        const notes = `https://github.com/ranaldsgift/KefinTweaks/releases/tag/${tag}`;

        await app.showUpdateAvailablePrompt();
        await app.prompts[0].buttons['Review release']();

        assert.equal(app.config.kefinTweaksRoot, originalRoot);
        assert.equal(app.config.kefinTweaksRootResolved, originalRoot);
        assert.deepEqual(app.opened, [notes]);
    });

    test('the version label is specific to the verified source', async t => {
        const app = fixture(t, { source: '/web/KefinTweaks' });
        app.replies[urls.marker] = revision.toUpperCase() + '\n';

        assert.equal(app.getInstalledVersionLabel(), 'Custom');
        await app.checkOnLogin();
        assert.equal(app.requests[0].cache, 'no-cache');
        assert.equal(app.getInstalledVersionLabel(), 'Custom (v0.5.3)');
        assert.equal(app.getInstalledVersionLabel({ kefinTweaksRoot: '/another/' }), 'Custom');
    });
});

describe('Git history', () => {
    test('a divergent fork can have both local edits and a pending release', async t => {
        const app = fixture(t, { status: 'diverged' });
        Object.assign(app.comparison, {
            ahead_by: 2,
            behind_by: 3,
            merge_base_commit: { sha: 'c'.repeat(40) }
        });

        const result = await app.isUpdateAvailable();
        assert.equal(result.status, 'Locally modified');
        assert.equal(result.available, true);
        await app.checkOnLogin();
        assert.equal(app.prompts.length, 1);
    });

    test('a development build that already contains the release stays quiet', async t => {
        const app = fixture(t, { status: 'behind' });
        const result = await app.isUpdateAvailable();

        assert.equal(result.status, 'Up to date');
        assert.equal(result.available, false);
        await app.checkOnLogin();
        assert.deepEqual(app.prompts, []);
    });

    test('a commit ahead of both main and the release is a local change', async t => {
        const app = fixture(t, { status: 'behind' });
        app.replies[urls.compare(revision, 'main')].status = 'behind';

        const result = await app.isUpdateAvailable();
        assert.equal(result.status, 'Locally modified');
        assert.equal(result.available, false);
    });

    for (const ref of ['v0.5', 'v0.5.0.1', 'v0.5.2', revision, 'main', 'experimental']) {
        test(`jsDelivr @${ref} compares the pinned version or resolved commit`, async t => {
            const app = fixture(t, {
                source: `${cdn}${ref}/`,
                resolved: `${cdn}${revision}/`,
                status: 'ahead'
            });
            const installed = ref.startsWith('v') ? ref : revision;
            const compare = urls.compare(installed);
            app.replies[compare] = app.comparison;

            assert.equal((await app.isUpdateAvailable()).available, true);
            assert.deepEqual(app.requestedUrls(), [urls.latest, compare]);
        });
    }

    test('a matching jsDelivr tag needs only the latest release', async t => {
        const app = fixture(t, { source: `${cdn}${tag}/` });

        assert.equal((await app.isUpdateAvailable()).available, false);
        assert.deepEqual(app.requestedUrls(), [urls.latest]);
    });

    for (const source of ['', cdn + 'latest/', cdn + 'main/']) {
        test(`skips unresolved source ${source || '(empty)'}`, async t => {
            const app = fixture(t, { source });
            assert.equal((await app.isUpdateAvailable()).available, false);
            assert.deepEqual(app.requests, []);
        });
    }
});

describe('Unverified installations', () => {
    const invalidMarkers = [
        '',
        '$Format:%H$',
        'abc1234',
        '<html>login</html>',
        'v0.5.2',
        revision + '/other'
    ];

    for (const marker of invalidMarkers) {
        test(`invalid revision "${marker}" never reaches GitHub`, async t => {
            const source = 'https://static.example/kt/';
            const app = fixture(t, { source });
            const url = source + 'kefinTweaks-revision.txt';
            app.replies[url] = marker;

            await app.checkOnLogin();
            assert.deepEqual(app.requestedUrls(), [url]);
            assert.equal(app.config.updateState, undefined);
            assert.deepEqual(app.prompts, []);
        });
    }

    const incompleteFork = { status: 'diverged', base_commit: { sha: revision } };
    const wrongBase = { status: 'ahead', base_commit: { sha: 'b'.repeat(40) } };
    const failures = [
        ['missing revision', urls.marker, new Response(null, { status: 404 })],
        ['rate-limited release', urls.latest, new Response(null, { status: 403 })],
        ['failed comparison', urls.compare(), new Response(null, { status: 503 })],
        ['offline comparison', urls.compare(), new Error('Offline')],
        ['unknown comparison', urls.compare(), { status: 'unexpected' }],
        ['empty comparison', urls.compare(), null],
        ['incomplete divergence', urls.compare(), incompleteFork],
        ['wrong base commit', urls.compare(), wrongBase],
        ['missing manifest', urls.manifest, new Response(null, { status: 404 })]
    ];

    for (const [name, url, reply] of failures) {
        test(`${name} leaves the badge hidden and notification state unchanged`, async t => {
            const app = fixture(t, { status: 'ahead' });
            app.replies[url] = reply;
            app.config.updateState = { latestVersion: 'v0.5.2', dismissed: false };

            const result = await app.isUpdateAvailable();
            assert.equal(result.status, 'Unable to verify');
            assert.equal(result.available, false);
            await app.checkOnLogin();
            await app.showUpdateAvailablePrompt();
            assert.deepEqual(app.prompts, []);
            assert.deepEqual(app.saves, []);
            assert.deepEqual(app.config.updateState, { latestVersion: 'v0.5.2', dismissed: false });
        });
    }
});

describe('Release checksums', () => {
    function publishedManifest(manifest) {
        return {
            name: 'kefinTweaks-manifest.json',
            digest: 'sha256:' + sha256(JSON.stringify(manifest))
        };
    }

    test('settings verify the published digest and all listed files', async t => {
        const app = fixture(t);
        app.replies[urls.latest].assets = [publishedManifest(app.manifest)];

        const result = await app.isUpdateAvailable();

        assert.equal(result.status, 'Up to date');
        assert.equal(result.verification.published, true);
        assert.equal(result.verification.count, 3);
        const fetched = app.requestedUrls();
        for (const asset of [urls.plugin, urls.injector, urls.style]) {
            assert.ok(fetched.includes(asset), asset);
        }
    });

    test('an older installation uses its own release digest', async t => {
        const app = fixture(t, { status: 'ahead' });
        const installed = 'v0.5.2';
        app.manifest.tag = installed;
        app.replies[urls.release(installed)] = {
            tag_name: installed,
            assets: [publishedManifest(app.manifest)]
        };

        const result = await app.isUpdateAvailable();
        assert.equal(result.status, 'Update available');
        assert.equal(result.verification.published, true);
    });

    const localChanges = [
        ['edited', 'custom'],
        ['missing', new Response(null, { status: 404 })]
    ];

    for (const [change, reply] of localChanges) {
        test(`${change} files alone do not imply a newer release`, async t => {
            const app = fixture(t);
            app.replies[urls.injector] = reply;

            const result = await app.isUpdateAvailable();
            assert.equal(result.status, 'Locally modified');
            assert.equal(result.available, false);
            assert.deepEqual([...result.verification.changed], ['injector.js']);
        });
    }

    test('a temporary server error is inconclusive', async t => {
        const app = fixture(t);
        app.replies[urls.injector] = new Response(null, { status: 503 });

        assert.equal((await app.isUpdateAvailable()).status, 'Unable to verify');
    });

    test('the settings label can show local edits alongside an update badge', async t => {
        const app = fixture(t, { status: 'ahead' });
        app.replies[urls.injector] = 'edited';
        const label = {};
        const badge = {
            dataset: {},
            isConnected: true,
            hidden: true,
            addEventListener() {},
            classList: { add() {} },
            parentElement: { querySelector: () => label }
        };

        await app.wireUpdateAvailableBadge(badge);

        assert.match(label.textContent, /Locally modified/);
        assert.match(label.title, /injector\.js/);
        assert.equal(badge.hidden, false);
        assert.equal(badge.textContent, 'Update available');
    });

    async function assertRejectedBeforeScan(app) {
        const result = await app.isUpdateAvailable();
        assert.equal(result.status, 'Unable to verify');
        assert.equal(result.available, false);
        assert.deepEqual(app.requestedUrls(), [
            urls.marker,
            urls.latest,
            urls.compare(),
            urls.manifest
        ]);
    }

    test('a manifest changed after publication fails before any assets load', async t => {
        const app = fixture(t);
        app.replies[urls.latest].assets = [publishedManifest(app.manifest)];
        app.manifest.files['injector.js'] = sha256('tampered');
        await assertRejectedBeforeScan(app);
    });

    test('Web Crypto is required to verify checksums', async t => {
        await assertRejectedBeforeScan(fixture(t, { crypto: null }));
    });

    test('an incomplete manifest is rejected', async t => {
        const app = fixture(t);
        delete app.manifest.files['kefinTweaks-plugin.js'];
        await assertRejectedBeforeScan(app);
    });

    test('a manifest for another revision is rejected', async t => {
        const app = fixture(t);
        app.manifest.revision = 'a'.repeat(40);
        await assertRejectedBeforeScan(app);
    });

    const invalidPaths = [
        '../x.js',
        '//other.example/x.js',
        'scripts/../x.js',
        'scripts/%2e%2e/x.js',
        'config/secret.js',
        'private.xml'
    ];

    for (const path of invalidPaths) {
        test(`rejects ${path} before requesting any asset`, async t => {
            const app = fixture(t);
            app.manifest.files[path] = sha256('unexpected');
            await assertRejectedBeforeScan(app);
        });
    }
});
