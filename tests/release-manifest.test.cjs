const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { prepare, createManifest } = require('../tools/release-manifest.cjs');

function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kt-manifest-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
    const write = (name, text) => fs.writeFileSync(path.join(dir, name), text);
    git('init', '-q');
    fs.mkdirSync(path.join(dir, 'scripts'));
    write('injector.js', 'original\n');
    write('kefinTweaks-plugin.js', 'plugin');
    write('scripts/example.css', 'body {}');
    write('pages.html', 'hello');
    write('poster.jpg', 'not a script');
    fs.copyFileSync(path.join(__dirname, '../.gitattributes'), path.join(dir, '.gitattributes'));
    fs.copyFileSync(path.join(__dirname, '../kefinTweaks-revision.txt'), path.join(dir, 'kefinTweaks-revision.txt'));
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--no-gpg-sign', '-qm', 'test fixture');
    git('tag', 'v1.2.3');
    return { dir, git, write };
}

test('checkout uses committed bytes even when deployed files have changed', t => {
    const { dir, git, write } = fixture(t);
    write('injector.js', 'locally modified');
    const data = createManifest(dir);
    assert.equal(data.revision, git('rev-parse', 'HEAD'));
    assert.equal(data.tag, 'v1.2.3');
    assert.deepEqual(Object.keys(data.files), ['injector.js', 'kefinTweaks-plugin.js', 'pages.html', 'scripts/example.css']);
    assert.equal(data.files['injector.js'], createHash('sha256').update('original\n').digest('hex'));
    assert.deepEqual(data, createManifest(dir, 'v1.2.3'));
});

test('archive embeds its SHA and retains the original baseline after extraction', t => {
    const { dir, git } = fixture(t);
    const extracted = path.join(dir, 'unpacked');
    fs.mkdirSync(extracted);
    git('archive', '--format=tar', '--output=release.tar', 'HEAD');
    execFileSync('tar', ['xf', path.join(dir, 'release.tar'), '-C', extracted]);
    const sha = git('rev-parse', 'HEAD');
    const marker = path.join(extracted, 'kefinTweaks-revision.txt');
    assert.equal(fs.readFileSync(marker, 'utf8').trim(), sha);
    prepare(dir, extracted);
    fs.writeFileSync(path.join(extracted, 'injector.js'), 'local');
    const out = path.join(dir, 'copy');
    assert.equal(prepare(extracted, out), sha);
    const metadata = JSON.parse(fs.readFileSync(path.join(out, 'kefinTweaks-manifest.json')));
    assert.deepEqual(metadata, createManifest(dir));
    fs.writeFileSync(marker, 'a'.repeat(40));
    assert.throws(() => prepare(extracted, out), /does not match/);
});
