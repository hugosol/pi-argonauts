import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtempDisposable, readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { build } from 'esbuild';
import { nodeTarget } from '../scripts/check-toolchain.mjs';
import manifest from './package.json' with { type: 'json' };

const root = import.meta.dirname;
const entries = {
    'pi-suite': 'pi/pi-suite',
    'durable-workflow': 'pi-durable/durable-workflow',
};
for (const host of ['pi', 'omp']) {
    entries[`${host}-model-cost`] = `${host}/model-cost`;
    for (const id of ['connect-argo', 'node-agent', 'chief-report']) {
        entries[`${host}-${id}`] = `${host}-auto/${id}`;
    }
}

// Pi-Babel locates its YAML relative to individual source modules. Preserve those
// relative URLs under the deployed asset root, except for actual host entry files.
const deployment = {
    name: 'pi-babel-deployment',
    setup(builder) {
        builder.onLoad({ filter: /[\\/]pi-babel[\\/].*\.ts$/ }, async ({ path }) => {
            const source = relative(builder.initialOptions.absWorkingDir, path).split(sep).join('/');
            let contents = await readFile(path, 'utf8');
            const host = source.match(/^extensions\/connect-argo\/harnesses\/(pi|omp)-auto\.ts$/)?.[1];
            if (host) {
                const entry = `new URL("../../../entrypoints/${host}-auto/connect-argo.ts", import.meta.url).href`;
                contents = replace(contents, entry, 'import.meta.url');
            } else {
                contents = contents.replaceAll('import.meta.url', `new URL(${JSON.stringify(`pi-babel/${source}`)}, import.meta.url).href`);
                if (source === 'extensions/model-cost/harnesses/pi.ts') {
                    contents = replace(contents, 'join(repositoryRoot, "entrypoints", "pi", "model-cost.ts")', 'join(repositoryRoot, "..", "pi-model-cost.mjs")');
                }
            }
            return { contents, loader: 'ts' };
        });
    },
};

function replace(text, pattern, replacement) {
    const result = text.replace(pattern, replacement);
    if (result === text) throw new Error(`Pi-Babel 入口已改变，请核对构建路径：${pattern}`);
    return result;
}

function exportBabel(stage) {
    const repo = resolve(root, '..', process.env.PI_BABEL_REPO || '../pi-babel');
    const commit = manifest.piBabelCommit;
    if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('piBabelCommit 必须是完整的 Git 提交号');
    const archive = join(stage, 'source.tar');
    try {
        execFileSync('git', ['--no-replace-objects', '-C', repo, 'archive', '--format=tar', '-o', archive,
            '--prefix=pi-babel/', `${commit}^{commit}`, '--', 'package.json', 'entrypoints', 'adapters', 'extensions', 'framework'],
            { env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } });
    } catch (cause) {
        throw new Error(`无法从 ${repo} 导出 Pi-Babel 提交 ${commit}。请检查 PI_BABEL_REPO 和本地提交。`, { cause });
    }
    execFileSync('tar', ['-xf', 'source.tar'], { cwd: stage });
    console.log(`[pi-babel] ${repo} @ ${commit}`);
    return join(stage, 'pi-babel');
}

export default async function buildExtensions(outputRoot) {
    await using stage = await mkdtempDisposable(join(root, 'node_modules/.source-'));
    const babel = exportBabel(stage.path);
    const outdir = join(outputRoot, 'lib/extensions');
    await build({
        absWorkingDir: babel,
        entryPoints: Object.entries(entries).map(([out, file]) => ({ out, in: join(babel, 'entrypoints', `${file}.ts`) })),
        outdir,
        outExtension: { '.js': '.mjs' },
        bundle: true,
        platform: 'node',
        target: nodeTarget,
        format: 'esm',
        // yaml's CommonJS entry requires Node built-ins at module load.
        banner: { js: `import { createRequire as bundleRequire } from 'node:module'; const require = bundleRequire(import.meta.url);` },
        loader: { '.md': 'text' },
        // These APIs must be supplied by the running host, not a second SDK instance.
        external: ['@earendil-works/pi-coding-agent', '@oh-my-pi/pi-coding-agent'],
        plugins: [deployment],
    });
    async function install(src, file) {
        const dest = join(outdir, file);
        await mkdir(dirname(dest), { recursive: true });
        await copyFile(src, dest);
    }
    for (const file of ['entrypoints/startup/auto.yaml', 'framework/config.yaml', 'extensions/connect-argo/config.yaml',
        'extensions/workflow-agent/config.yaml', 'extensions/model-cost/config.yaml']) {
        await install(join(babel, file), `pi-babel/${file}`);
    }
    // framework/config.yaml selects this package by path. Only its public child
    // registration API is loaded, never the pi-subagents extension itself.
    for (const file of ['package.json', 'LICENSE', 'src/api/required-child-extensions.js', 'src/shared/required-child-extensions.js']) {
        await install(join(root, 'node_modules/pi-subagents', file), `pi-babel/node_modules/pi-subagents/${file}`);
    }
    for (const host of ['pi', 'omp']) {
        const file = `${host}-herdr-agent-state.ts`;
        await install(join(root, 'herdr', file), file);
    }
    for (const file of ['LICENSE', 'NOTICE']) await install(join(root, 'herdr', file), `HERDR-${file}`);
    await install(join(root, 'node_modules/yaml/LICENSE'), 'YAML-LICENSE');
    await install(join(root, 'CHORD-LICENSE'), 'CHORD-LICENSE');
}

if (import.meta.main) await buildExtensions(resolve(root, '..'));
