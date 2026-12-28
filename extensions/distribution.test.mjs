import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

async function deploy(t) {
    const root = await mkdtemp(join(tmpdir(), 'argonauts extensions '));
    t.after(() => rm(root, { recursive: true, force: true }));
    await cp(new URL('../lib/extensions/', import.meta.url), root, { recursive: true });
    return root;
}

test('the distributed Herdr integrations and license match the attributed upstream release', async () => {
    const read = file => readFile(new URL(`../lib/extensions/${file}`, import.meta.url));
    // Git blob IDs from herdrdev/herdr v0.9.5, not hashes of our own vendor tree.
    const blobs = {
        'pi-herdr-agent-state.ts': '276c964daf6a61f593ab3a8d3f7c1e0ed626d1b1',
        'omp-herdr-agent-state.ts': 'fce62106f61c0f68902ad47a5eef0b4d19531379',
        'HERDR-LICENSE': '261eeb9e9f8b2b4b0d119366dda99c6fd7d35c64',
    };
    for (const [file, expected] of Object.entries(blobs)) {
        const data = await read(file);
        const blob = createHash('sha1').update(`blob ${data.length}\0`).update(data).digest('hex');
        assert.equal(blob, expected, file);
    }
    assert.match(String(await read('HERDR-NOTICE')), /herdrdev\/herdr\/tree\/2ecf19a92fc3a7fff75b6ce3655ef04f4625ec01/);
});

test('OMP entries and the native workflow import outside the checkout', async t => {
    const root = await deploy(t);
    const load = file => import(pathToFileURL(join(root, file)));
    for (const file of ['connect-argo.mjs', 'node-agent.mjs', 'chief-report.mjs', 'model-cost.mjs', 'herdr-agent-state.ts']) {
        assert.equal(typeof (await load(`omp-${file}`)).default, 'function', file);
    }
    const workflow = await load('durable-workflow.mjs');
    assert.equal(typeof workflow.createNativeWorkflow, 'function');
    assert.equal(workflow.default, workflow.createNativeWorkflow);
});

test('Pi loads managed commands and codemode from the deployed entries only', async t => {
    const root = await deploy(t);
    const config = join(root, 'suite.json');
    await writeFile(config, JSON.stringify({ version: 1, codemode: 'on', mcpServers: {} }));
    const connect = join(root, 'pi-connect-argo.mjs');
    const other = join(root, 'other.mjs');
    await cp(connect, other);
    const agent = join(root, 'agent');
    const previous = process.env;
    process.env = {
        SystemRoot: previous.SystemRoot, PATH: previous.PATH, HOME: root, USERPROFILE: root,
        APPDATA: root, LOCALAPPDATA: root, PI_CODING_AGENT_DIR: agent,
        PI_ARGONAUTS_LAUNCH_ID: 'isolated-load', PI_ARGONAUTS_CONNECT_ARGO_ENTRYPOINT: connect,
    };
    process.argv.push('--pi-suite-config', config);
    t.after(() => { process.env = previous; process.argv.splice(-2); });
    const { discoverAndLoadExtensions } = await import('../pi-durable/node_modules/@earendil-works/pi-coding-agent/dist/index.js');
    const paths = [other, connect, ...['model-cost.mjs', 'suite.mjs', 'node-agent.mjs', 'chief-report.mjs', 'herdr-agent-state.ts']
        .map(file => join(root, `pi-${file}`))];
    const { extensions, errors } = await discoverAndLoadExtensions(paths, root, agent);
    assert.deepEqual(errors, []);
    assert.deepEqual(extensions.filter(e => e.commands.has('connect-argo')).map(e => e.resolvedPath), [connect]);
    assert.ok(extensions.some(e => e.commands.has('budget')));
    assert.ok(extensions.some(e => e.tools.has('codemode')));
});
