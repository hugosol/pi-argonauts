import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import buildExtensions from '../extensions/build.mjs';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { join, relative, resolve, sep } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

// This test owns a fresh installation. Never forward an operator’s API token to its children.
delete process.env.PI_ARGONAUTS_API_TOKEN;
const root = resolve(import.meta.dirname, '..');
const tar = join(process.env.SystemRoot, 'System32', 'tar.exe');
const metadata = execFileSync('cargo', ['metadata', '--locked', '--no-deps', '--format-version=1'], { cwd: join(root, 'backend') });
const { version } = JSON.parse(metadata).packages.find(pkg => pkg.name === 'pi-argonauts');
const archive = suffix => join(root, `dist/pi-argonauts-${version}-windows-x64${suffix}.zip`);

function entries(suffix) {
    return execFileSync(tar, ['-tf', archive(suffix)], { encoding: 'utf8' }).trim().split(/\r?\n/).sort();
}

function files(dir) {
    return readdirSync(dir, { recursive: true, withFileTypes: true }).filter(file => file.isFile())
        .map(file => relative(dir, join(file.parentPath, file.name))).sort();
}

// Direct loopback only: no environment proxy and no automatic redirects.
function json(port, path, method, token, body) {
    return new Promise((resolve, reject) => {
        const req = request({
            hostname: '127.0.0.1', port, path, method, agent: false, signal: AbortSignal.timeout(10000),
            headers: {
                ...(token && { Authorization: 'Bearer ' + token }),
                ...(body && { 'Content-Type': 'application/json' }),
            },
        }, response => {
            let text = '';
            response.setEncoding('utf8');
            response.on('data', chunk => { text += chunk; });
            response.on('error', reject);
            response.on('end', () => {
                if (response.statusCode !== 200) return reject(new Error(path + ': HTTP ' + response.statusCode));
                try { resolve(JSON.parse(text)); }
                catch { reject(new Error(path + ': invalid JSON')); }
            });
        });
        req.on('error', reject);
        req.end(body && JSON.stringify(body));
    });
}

async function checkDeployment(dir, inspect) {
    const child = spawn(join(dir, 'pi-argonauts.exe'), [], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
    const closed = once(child, 'close');
    const ready = new Promise((resolve, reject) => {
        child.on('error', reject);
        child.on('close', code => reject(new Error('Deployment exited before sign-in: ' + code)));
        child.stderr.resume();
        createInterface({ input: child.stdout }).on('line', line => {
            const login = /^\[pi-argonauts\] Sign in \(10 min\): http:\/\/127\.0\.0\.1:(\d+)\/#login=([\w.~-]+)$/.exec(line);
            if (login) resolve({ port: Number(login[1]), token: login[2] });
        });
    });
    const timeout = setTimeout(() => child.kill(), 30000);
    try {
        const { port, token } = await ready;
        await assert.rejects(json(port, '/api/task-backgrounds', 'GET', null), /HTTP 401/);
        const browser = await json(port, '/api/security/exchange', 'POST', null, { token, label: 'Release check' });
        assert.equal(browser.temporary, false);
        assert.ok(browser.token?.startsWith('web_'));
        const api = await json(port, '/api/security/tokens', 'POST', browser.token, { label: 'Release automation' });
        assert.ok(api.token?.startsWith('api_'));
        await inspect((path, body) => json(port, path, body ? 'PUT' : 'GET', api.token, body));
    } finally {
        clearTimeout(timeout);
        child.kill();
        await closed;
    }
}

// Extract outside the checkout so host imports cannot use the developer's node_modules.
test('standalone Windows install and in-place upgrade', async t => {
    const temp = mkdtempSync(join(tmpdir(), 'herdr release '));
    t.after(() => rmSync(temp, { recursive: true, force: true }));
    const dir = join(temp, 'install');
    const expected = join(temp, 'defaults');
    mkdirSync(dir);
    mkdirSync(expected);
    const read = name => readFileSync(join(dir, name), 'utf8');
    const installation = entries('');
    assert.deepEqual(entries('-update'), installation.filter(name => !name.startsWith('meta-data/')));
    assert.deepEqual(installation.filter(name => /^meta-data\/suites\/[^/]+\/setup\.(md|toml)$/.test(name)), []);
    execFileSync(tar, ['-xf', archive('')], { cwd: dir });
    assert.deepEqual(readdirSync(dir).sort(), [
        'GETTING-STARTED.md', 'agent-host', 'lib', 'meta-data', 'pi-argonauts.exe', 'pi-argonauts.toml',
        'setup.md', 'setup.toml', 'static',
    ]);
    const system = read('pi-argonauts.toml');
    assert.match(system, /^behavior_directory = '\$\{core\.roots\.meta_data\}\/behaviors'$/m);
    assert.match(system, /^local_file = "config\.toml"$/m);
    assert.match(system, /^static_directory = "\$\{core\.roots\.project\}\/static"/m);
    assert.match(system, /^active = 'direct'/m);
    assert.match(system, /^port = 18787\b/m);
    assert.deepEqual(readdirSync(join(dir, 'lib')).sort(), [
        'agent-host-sdk.d.mts', 'agent-host-sdk.mjs', 'extensions', 'pi-durable.mjs',
    ]);
    const development = join(temp, 'development');
    await buildExtensions(development);
    const extensions = ['durable-workflow.mjs', 'pi-suite.mjs', 'HERDR-LICENSE', 'HERDR-NOTICE',
        'pi-babel/entrypoints/startup/auto.yaml', 'pi-babel/framework/config.yaml',
        ...['connect-argo', 'workflow-agent', 'model-cost'].map(id => 'pi-babel/extensions/' + id + '/config.yaml')];
    for (const host of ['pi', 'omp']) {
        extensions.push(host + '-herdr-agent-state.ts');
        for (const id of ['connect-argo', 'node-agent', 'chief-report', 'model-cost']) extensions.push(host + '-' + id + '.mjs');
    }
    for (const file of extensions) {
        const path = 'lib/extensions/' + file;
        assert.ok(installation.includes(path), path);
        assert.ok(readFileSync(join(dir, path)).equals(readFileSync(join(development, path))), path);
    }
    assert.match(read('lib/extensions/HERDR-LICENSE'), /Apache License/);
    assert.doesNotMatch(read('meta-data/task-options.toml'), /\[\[extensions\]\]/);
    const codeUsers = [
        'code-implementation-omp', 'codebase-exploration-omp', 'codebase-exploration-pi', 'impeccable-omp',
        'mengto-omp', 'pstack-grilling-suite-omp', 'rust-omp', 'taste-skill-omp',
    ];
    for (const id of readdirSync(join(dir, 'meta-data/suites'))) {
        if (!installation.includes('meta-data/suites/' + id + '/suite.json')) continue;
        const suite = JSON.parse(read('meta-data/suites/' + id + '/suite.json'));
        const refs = (suite.bricks ?? []).filter(name => name.startsWith('codebase-tools-'));
        assert.deepEqual(refs, codeUsers.includes(id) ? ['codebase-tools-' + suite.harness] : [], id);
        assert.ok(!suite.extensions?.some(path => path.endsWith('/codebase-tools.ts')), id);
    }
    for (const harness of ['pi', 'omp']) {
        const tools = JSON.parse(read('meta-data/bricks/codebase-tools-' + harness + '/brick.json'));
        assert.deepEqual(tools.harnesses, [harness]);
        assert.deepEqual(tools.extensions, ['${core.agent.toolkit}/entrypoints/' + harness + '-auto/codebase-tools.ts']);
    }

    const { tasks } = JSON.parse(read('meta-data/tasks.json'));
    for (const harness of ['pi', 'omp']) {
        const id = `ok-use-${harness}`;
        assert.equal(tasks.find(task => task.id === id)?.suite, id);
        const suite = JSON.parse(read(`meta-data/suites/${id}/suite.json`));
        assert.equal(suite.harness, harness);
        assert.deepEqual(suite.bricks, ['ok-use'], id);
        assert.deepEqual(suite.skills, []);
        assert.ok(!installation.includes(`meta-data/suites/${id}/mcp.json`));
        if (harness === 'pi') assert.equal(suite.codemode, 'on');
    }
    const brick = JSON.parse(read('meta-data/bricks/ok-use/brick.json'));
    assert.deepEqual(brick.harnesses, ['pi', 'omp']);
    assert.deepEqual(brick.skills, ['${features.brick.repositories.ok_use}/.build/skills/ok-use']);
    assert.deepEqual(JSON.parse(read('meta-data/bricks/ok-use/mcp.json')).mcpServers, {
        'ok-use': { command: '${environment.features.brick.ok-use.python}', args: ['-m', 'ok_use'] },
    });

    const backgrounds = ['lights', 'starfield'];
    const backgroundDir = id => 'meta-data/task-backgrounds/' + id;
    const defaults = join(temp, 'defaults.tar');
    execFileSync('git', ['archive', '--format=tar', '-o', defaults, 'HEAD', '--', 'setup.toml', 'setup.md',
        'meta-data/tasks.json', 'meta-data/task-options.toml', 'meta-data/triggers.json', 'meta-data/behaviors',
        ...backgrounds.flatMap(id => ['background.json', 'style.css'].map(file => backgroundDir(id) + '/' + file)),
        'meta-data/workflow-maps', 'meta-data/suites', 'meta-data/bricks', 'meta-data/scripts', 'meta-data/docs'], { cwd: root });
    execFileSync(tar, ['-xf', defaults], { cwd: expected });
    assert.deepEqual(files(join(dir, 'meta-data')), files(join(expected, 'meta-data')));
    for (const file of files(expected)) {
        assert.ok(readFileSync(join(dir, file)).equals(readFileSync(join(expected, file))), file);
    }
    const hosts = { direct: 'direct', app: 'herdr-app', tui: 'herdr-tui' };
    for (const [name, folder] of Object.entries(hosts)) {
        const entry = 'agent-host/' + folder + '/index.mts';
        assert.ok(system.includes("implementations." + name + ".entry = '${core.roots.project}/" + entry + "'"));
        const host = await import(pathToFileURL(join(dir, entry)));
        assert.equal(typeof host.default.launch, 'function');
    }
    const durable = spawnSync(process.execPath, ['lib/pi-durable.mjs'], {
        cwd: dir, input: JSON.stringify({ model: 'local/test', authFile: join(dir, 'absent.json') }) + '\n',
        encoding: 'utf8', timeout: 10000,
    });
    assert.equal(durable.status, 1, durable.stderr);
    assert.equal(JSON.parse(durable.stdout).code, 'auth-file');

    const product = files(dir).filter(file => !file.startsWith('meta-data' + sep));
    writeFileSync(join(dir, 'config.toml'), 'core.server.port = 0\n');
    const common = '/api/suites/pi-common';
    const original = JSON.stringify({ name: 'Pi Common', harness: 'pi', skills: ['user-skill'] });
    await checkDeployment(dir, async request => {
        assert.deepEqual(await request('/api/task-backgrounds'), {
            backgrounds: backgrounds.map(id => ({
                id, ...JSON.parse(read(backgroundDir(id) + '/background.json')), css: read(backgroundDir(id) + '/style.css'),
            })),
            issues: [],
        });
        const catalog = await request('/api/scheduler/behaviors');
        assert.ok(catalog.behaviors.some(item => item.id === 'bot-map-create-bot-v2' && item.map_file === 'create-behavior-v2.json'));
        const list = await request('/api/suites');
        assert.deepEqual(list.errors, []);
        assert.equal(list.suites.filter(s => s.suiteType !== 'feature').length, 4);
        const { files: setup } = await request('/api/bricks/ok-use/setup');
        for (const file of ['setup.toml', 'setup.md']) {
            assert.equal(setup[file], read('meta-data/bricks/ok-use/' + file));
        }
        const { bricks } = await request('/api/config/environment');
        assert.deepEqual(bricks.filter(brick => brick.dependencies.includes('features.brick.ok-use.python')).map(brick => brick.id), ['ok-use']);
        assert.deepEqual(bricks.find(brick => brick.id === 'ok-use')?.dependencies, ['features.brick.ok-use.python']);
        assert.ok(bricks.find(brick => brick.id === 'pi-autoresearch')?.dependencies.includes('core.git'));
        for (const host of ['pi', 'omp']) {
            const detail = await request('/api/suites/' + host + '-system');
            for (const entry of detail.composition.extensions) assert.ok(installation.includes(entry.path), entry.path);
            const prefs = await request('/api/suites/' + host + '-common');
            assert.deepEqual(JSON.parse(prefs.files['suite.json'].text).bricks, [host + '-model-cost']);
        }
        await request(common, { id: 'pi-common', files: { 'suite.json': { text: original, hash: null } } });
    });
    const customCss = '.background { background: #123; }';
    writeFileSync(join(dir, backgroundDir('lights'), 'style.css'), customCss);
    rmSync(join(dir, backgroundDir('starfield')), { recursive: true });
    writeFileSync(join(dir, 'lib/extensions/pi-connect-argo.mjs'), 'old product');
    execFileSync(tar, ['-xf', archive('-update')], { cwd: dir });
    await checkDeployment(dir, async request => {
        const catalog = await request('/api/task-backgrounds');
        assert.deepEqual(catalog.issues, []);
        assert.deepEqual(catalog.backgrounds.map(item => [item.id, item.css]), [['lights', customCss]]);
        const prefs = await request(common);
        assert.equal(prefs.files['suite.json'].text, original);
        assert.equal(read('lib/extensions/pi-connect-argo.mjs'), readFileSync(join(development, 'lib/extensions/pi-connect-argo.mjs'), 'utf8'));
    });
    const upgrade = join(temp, 'upgrade');
    for (const folder of ['.data', 'meta-data/bricks/private', 'meta-data/suites/private', 'agent-host', 'lib/extensions']) mkdirSync(join(upgrade, folder), { recursive: true });
    const user = ['config.toml', 'meta-data/tasks.json', 'meta-data/task-options.toml', 'agent-host/custom.mts', '.data/docks.json',
        'meta-data/bricks/private/brick.json', 'meta-data/bricks/private/setup.toml', 'meta-data/bricks/private/setup.md',
        'meta-data/suites/private/suite.json', '.data/pi-argonauts.db'];
    for (const file of user) writeFileSync(join(upgrade, file), 'user edit');
    writeFileSync(join(upgrade, 'pi-argonauts.toml'), 'old product');
    writeFileSync(join(upgrade, 'lib/extensions/pi-connect-argo.mjs'), 'old product');
    execFileSync(tar, ['-xf', archive('-update')], { cwd: upgrade });
    for (const file of user) assert.equal(readFileSync(join(upgrade, file), 'utf8'), 'user edit', file);
    for (const file of product) assert.ok(readFileSync(join(dir, file)).equals(readFileSync(join(upgrade, file))), file);
});
