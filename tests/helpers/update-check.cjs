const assert = require('node:assert/strict');
const { createHash, webcrypto } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Run the installer body in a fresh browser context so tests can trigger the
// private login check without starting Jellyfin or changing the public API.
const filename = path.resolve(__dirname, '../../kefinTweaks-plugin.js');
const source = fs.readFileSync(filename, 'utf8');
const wrapper = source.match(/\(function\(\) \{([\s\S]+)\}\)\(\);\s*$/);
assert.ok(wrapper, 'Installer wrapper not found');
const installer = new vm.Script(wrapper[1], { filename });

const revision = '1234567890abcdef1234567890abcdef12345678';
const tag = 'v0.5.3';
const cdn = 'https://cdn.jsdelivr.net/gh/ranaldsgift/KefinTweaks@';
const api = 'https://api.github.com/repos/ranaldsgift/KefinTweaks';
const root = '/web/KefinTweaks/';
const base = 'https://media.example' + root;
const urls = {
    marker: base + 'kefinTweaks-revision.txt',
    manifest: base + 'kefinTweaks-manifest.json',
    injector: base + 'injector.js',
    plugin: base + 'kefinTweaks-plugin.js',
    style: base + 'scripts/test.css',
    latest: api + '/releases/latest',
    release: version => api + '/releases/tags/' + version,
    compare: (from = revision, to = tag) => `${api}/compare/${from}...${to}?per_page=1`
};

function sha256(data) {
    return createHash('sha256').update(data).digest('hex');
}

function fixture(t, options = {}) {
    const { source = root, resolved = source, status = 'identical', crypto = webcrypto } = options;
    const config = { kefinTweaksRoot: source, kefinTweaksRootResolved: resolved };
    const manifest = {
        schema: 1,
        revision,
        files: {
            'injector.js': sha256('original'),
            'kefinTweaks-plugin.js': sha256('installer'),
            'scripts/test.css': sha256('body {}')
        }
    };
    const comparison = { status, base_commit: { sha: revision } };
    const replies = {
        [urls.marker]: revision,
        [urls.manifest]: manifest,
        [urls.injector]: 'original',
        [urls.plugin]: 'installer',
        [urls.style]: 'body {}',
        [urls.latest]: { tag_name: tag, assets: [] },
        [urls.compare()]: comparison,
        [urls.compare(revision, 'main')]: { status: 'ahead', base_commit: { sha: revision } }
    };

    const requests = [];
    const unexpected = [];
    const prompts = [];
    const saves = [];
    const opened = [];

    // The checker catches network errors. Surface unexpected requests even
    // when the test expects verification to fail.
    t.after(() => assert.deepEqual(unexpected, []));

    const browser = {
        URL,
        TextDecoder,
        crypto,
        console: { log() {}, warn() {} },
        document: {
            baseURI: 'https://media.example/web/index.html',
            readyState: 'loading',
            addEventListener() {}
        },
        open: url => opened.push(url),
        KefinTweaksConfig: config,
        KefinTweaksUtils: {
            saveConfigToJavaScriptInjector({ updateState }) {
                saves.push({ ...updateState });
                return true;
            }
        },
        async fetch(input, init) {
            const url = String(input);
            requests.push({ url, ...init });
            if (!Object.hasOwn(replies, url)) unexpected.push(url);
            const reply = replies[url];
            if (reply instanceof Error) throw reply;
            if (reply instanceof Response) return reply.clone();
            return typeof reply === 'string' ? new Response(reply) : Response.json(reply);
        }
    };
    browser.window = browser;
    installer.runInNewContext(browser);
    browser.showInstallerToast = (message, { buttons }) => {
        const actions = buttons.map(button => [button.label, button.onClick]);
        prompts.push({ message, buttons: Object.fromEntries(actions) });
    };

    return {
        ...browser.KefinTweaksInstaller,
        checkOnLogin: browser.checkPinnedVersionUpdate,
        config,
        replies,
        manifest,
        comparison,
        requests,
        requestedUrls: () => requests.map(request => request.url),
        prompts,
        saves,
        opened
    };
}

module.exports = { fixture, revision, tag, cdn, urls, sha256 };
