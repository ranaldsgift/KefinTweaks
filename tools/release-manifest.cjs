// Build a reference from committed blobs, never from the files being checked.
// Usage: node tools/release-manifest.cjs <output-directory> [git-ref]
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const marker = 'kefinTweaks-revision.txt';
const manifest = 'kefinTweaks-manifest.json';
const shaPattern = /^[a-f0-9]{40}$/;
const runtimeFile = /^(?:(?:configuration|helpers|pages|scripts|skins)\/(?:[\w-][\w.-]*\/)*)?[\w-][\w.-]*\.(?:js|css|html)$/;

function git(cwd, ...args) {
    return execFileSync('git', args, { cwd, maxBuffer: 16 * 1024 * 1024 });
}

function createManifest(repo, ref = 'HEAD') {
    const revision = git(repo, 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}').toString().trim();
    if (!shaPattern.test(revision)) throw new Error('Expected a full Git revision');
    const files = {};
    const tree = git(repo, 'ls-tree', '-rz', revision).toString().split('\0');
    for (const row of tree) {
        const [entry, name] = row.split('\t');
        if (!name || !runtimeFile.test(name)) continue;
        if (!entry.startsWith('100')) throw new Error('Expected a regular file: ' + name);
        const blob = git(repo, 'cat-file', 'blob', entry.split(' ')[2]);
        files[name] = createHash('sha256').update(blob).digest('hex');
    }
    if (!files['injector.js'] || !files['kefinTweaks-plugin.js']) throw new Error('Missing KefinTweaks entry points');
    const tags = git(repo, 'tag', '--points-at', revision).toString().split('\n');
    const tag = tags.find(t => /^v?\d+(?:\.\d+){1,3}$/i.test(t));
    return { schema: 1, revision, tag, files };
}

function prepare(source, destination, ref) {
    // An extracted release bundle carries both files. Never recreate its
    // baseline by hashing the possibly modified contents of the extraction.
    let revision, bytes;
    if (fs.existsSync(path.join(source, '.git'))) {
        const data = createManifest(source, ref);
        revision = data.revision;
        bytes = Buffer.from(JSON.stringify(data, null, 2) + '\n');
    } else {
        if (ref) throw new Error('A Git ref requires a checkout');
        revision = fs.readFileSync(path.join(source, marker), 'utf8').trim();
        bytes = fs.readFileSync(path.join(source, manifest));
        const data = JSON.parse(bytes);
        if (!shaPattern.test(revision) || data.schema !== 1 || data.revision !== revision || !data.files?.['injector.js']) {
            throw new Error('Release metadata does not match the archive revision');
        }
    }
    fs.mkdirSync(destination, { recursive: true });
    fs.writeFileSync(path.join(destination, manifest), bytes);
    fs.writeFileSync(path.join(destination, marker), revision + '\n');
    return revision;
}

if (require.main === module) {
    const [, , destination, ref] = process.argv;
    if (!destination) throw new Error('Usage: node tools/release-manifest.cjs <output-directory> [git-ref]');
    console.log(prepare(path.resolve(__dirname, '..'), destination, ref));
}

module.exports = { createManifest, prepare };
