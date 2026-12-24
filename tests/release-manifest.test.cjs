// Run with node --test tests/release-manifest.test.cjs
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createManifest, prepare } = require('../tools/release-manifest.cjs');

const marker = 'kefinTweaks-revision.txt';
const manifest = 'kefinTweaks-manifest.json';
const tag = 'v1.2.3';

function checkout(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kt-manifest-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    function git(...args) {
        return execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
    }

    git('init', '-q');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.invalid');

    fs.mkdirSync(path.join(dir, 'scripts'));
    fs.writeFileSync(path.join(dir, 'injector.js'), 'original\n');
    fs.writeFileSync(path.join(dir, 'kefinTweaks-plugin.js'), 'plugin');
    fs.writeFileSync(path.join(dir, 'scripts/example.css'), 'body {}');
    fs.writeFileSync(path.join(dir, 'pages.html'), 'hello');
    fs.writeFileSync(path.join(dir, 'poster.jpg'), 'image');

    // Exercise the project's actual export-subst rule and revision placeholder.
    for (const file of ['.gitattributes', marker]) {
        fs.copyFileSync(path.resolve(__dirname, '..', file), path.join(dir, file));
    }

    git('add', '.');
    git('commit', '--no-gpg-sign', '-qm', 'Test release');
    git('tag', '--no-sign', tag);
    return { dir, git, revision: git('rev-parse', 'HEAD') };
}

function unpackRelease(t) {
    const { dir, git, revision } = checkout(t);
    const bundle = path.join(dir, 'bundle');
    const output = path.join(dir, 'output');
    const archive = path.join(dir, 'release.tar');
    git('archive', '--format=tar', '--output', archive, 'HEAD');
    fs.mkdirSync(bundle);
    execFileSync('tar', ['xf', archive, '-C', bundle]);
    return { dir, bundle, output, revision };
}

test('a checkout hashes committed runtime files even when local files have changed', t => {
    const { dir, revision } = checkout(t);
    fs.writeFileSync(path.join(dir, 'injector.js'), 'locally modified');

    const data = createManifest(dir);

    assert.equal(data.revision, revision);
    assert.equal(data.tag, tag);
    assert.deepEqual(data, createManifest(dir, tag));
    assert.deepEqual(Object.keys(data.files), [
        'injector.js',
        'kefinTweaks-plugin.js',
        'pages.html',
        'scripts/example.css'
    ]);
    const original = createHash('sha256').update('original\n').digest('hex');
    assert.equal(data.files['injector.js'], original);
});

test('git archive embeds the full commit ID', t => {
    const { bundle, revision } = unpackRelease(t);
    assert.equal(fs.readFileSync(path.join(bundle, marker), 'utf8').trim(), revision);
});

test('an extracted bundle keeps its original checksums after local edits', t => {
    const { dir, bundle, output, revision } = unpackRelease(t);
    prepare(dir, bundle);
    fs.writeFileSync(path.join(bundle, 'injector.js'), 'locally modified');

    assert.equal(prepare(bundle, output), revision);
    const copied = fs.readFileSync(path.join(output, manifest), 'utf8');
    assert.deepEqual(JSON.parse(copied), createManifest(dir));
});

test('a bundle with a mismatched revision cannot be deployed', t => {
    const { dir, bundle, output } = unpackRelease(t);
    prepare(dir, bundle);
    fs.writeFileSync(path.join(bundle, marker), 'a'.repeat(40));

    assert.throws(() => prepare(bundle, output), /does not match/);
});
