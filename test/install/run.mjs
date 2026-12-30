// Packs the node, installs the tarball into an empty n8n, starts that n8n and checks what it loaded.
// This is what a user gets from `npm install`, so it catches packaging mistakes that unit tests cannot.
//
//   npm run test:install
//
// Needs network access (it downloads n8n). Set N8N_VERSION to test a specific n8n release.
// It only ever stops the n8n it started itself, and uses ports 5690 and 5691 (override with
// TEST_N8N_PORT / TEST_N8N_BROKER_PORT) so it never touches an n8n you already have running.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..', '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const port = process.env.TEST_N8N_PORT ?? '5690';
const brokerPort = process.env.TEST_N8N_BROKER_PORT ?? '5691';
const n8nVersion = process.env.N8N_VERSION ?? 'latest';
const base = `http://localhost:${port}`;

const failures = [];
const check = (label, ok, detail = '') => {
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${ok || !detail ? '' : `  (${detail})`}`);
	if (!ok) failures.push(label);
};

const work = mkdtempSync(join(tmpdir(), 'miro-node-install-'));
let n8n;

function stopN8n() {
	if (!n8n || n8n.exitCode !== null) return;
	try {
		process.kill(-n8n.pid, 'SIGTERM'); // the whole group n8n was started in, nothing else
	} catch {
		/* already gone */
	}
}

async function main() {
	console.log(`Working in ${work}`);

	console.log('Building and packing...');
	execFileSync('npm', ['run', 'build'], { cwd: root, stdio: 'ignore' });
	const packed = execFileSync('npm', ['pack', '--pack-destination', work, '--silent'], { cwd: root })
		.toString()
		.trim()
		.split('\n')
		.pop();
	const tarball = join(work, packed);
	check('npm pack produced a tarball', Boolean(packed));

	const files = execFileSync('tar', ['-tzf', tarball]).toString().split('\n').filter(Boolean);
	check('tarball holds no build cache or source files', !files.some((f) => /tsbuildinfo|\.ts$/.test(f) && !f.endsWith('.d.ts')));
	check('tarball is small (under 50 kB)', readSize(tarball) < 50_000, `${readSize(tarball)} bytes`);

	console.log('Installing into an empty n8n folder...');
	const nodesDir = join(work, 'home', '.n8n', 'nodes');
	mkdirSync(nodesDir, { recursive: true });
	writeFileSync(join(nodesDir, 'package.json'), '{"name":"installed-nodes","private":true,"dependencies":{}}');
	execFileSync('npm', ['install', '--no-audit', '--no-fund', tarball], { cwd: nodesDir, stdio: 'ignore' });

	console.log(`Starting n8n (${n8nVersion}) on port ${port}... this can take a few minutes the first time.`);
	let log = '';
	n8n = spawn('npx', ['--yes', `n8n@${n8nVersion}`, 'start'], {
		cwd: work,
		detached: true,
		env: {
			...process.env,
			N8N_USER_FOLDER: join(work, 'home'),
			N8N_PORT: port,
			N8N_RUNNERS_BROKER_PORT: brokerPort,
			N8N_DIAGNOSTICS_ENABLED: 'false',
			N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
		},
	});
	n8n.stdout.on('data', (d) => (log += d));
	n8n.stderr.on('data', (d) => (log += d));
	await waitFor(() => /accessible via/.test(log) || n8n.exitCode !== null, 300_000);
	check('n8n started with the package installed', /accessible via/.test(log), log.split('\n').slice(-3).join(' | '));
	if (!/accessible via/.test(log)) return;

	// A throwaway owner on this throwaway instance. The password lives only in memory.
	const password = `Tmp${randomBytes(6).toString('hex')}A1`;
	const setup = await fetch(`${base}/rest/owner/setup`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ email: 'test@example.com', firstName: 'T', lastName: 'T', password }),
	});
	const cookie = (setup.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
	check('could sign in to the test n8n', setup.ok && cookie !== '');
	const get = async (path) => (await fetch(`${base}${path}`, { headers: { cookie } }));
	const json = async (path) => {
		const body = await (await get(path)).json();
		return Array.isArray(body) ? body : (body.data ?? body);
	};

	const nodes = await json('/types/nodes.json');
	const credentials = await json('/types/credentials.json');
	const ours = nodes.filter((n) => n.name.startsWith(`${pkg.name}.`));
	const node = ours.find((n) => n.name === `${pkg.name}.miroTemplateBoard`);

	check('n8n loaded the node', Boolean(node));
	check('n8n also loaded the tool version', ours.some((n) => n.name.endsWith('Tool')));
	if (node) {
		const operation = node.properties.find((p) => p.name === 'operation');
		check('operation "Create From Template" has an action label', operation?.options?.some((o) => o.value === 'createFromTemplate' && o.action));
		for (const name of ['sourceBoard', 'teamId', 'boardName', 'frameContent']) {
			check(`"${name}" is required`, node.properties.find((p) => p.name === name)?.required === true);
		}
		check('node uses exactly our two credentials', JSON.stringify(node.credentials.map((c) => c.name).sort()) === JSON.stringify(['miroApi', 'miroTemplateBoardOAuth2Api']));
	}

	const ourCredentials = credentials.filter((c) => JSON.stringify(c.iconUrl ?? c.icon ?? '').includes(pkg.name));
	check('both credentials loaded', ourCredentials.length === 2, ourCredentials.map((c) => c.name).join(', '));
	const builtIn = credentials.filter((c) => c.name === 'miroOAuth2Api');
	check('no credential of ours shares a name with n8n\'s built-in Miro credential', builtIn.length <= 1 && !ourCredentials.some((c) => c.name === 'miroOAuth2Api'));

	const iconPath = typeof node?.iconUrl === 'string' ? node.iconUrl : node?.iconUrl?.light;
	check('the icon is served', typeof iconPath === 'string' && (await get(`/${iconPath.replace(/^\//, '')}`)).ok, String(iconPath));
}

function readSize(file) {
	return readFileSync(file).length;
}

async function waitFor(condition, ms) {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (condition()) return;
		await new Promise((r) => setTimeout(r, 1000));
	}
}

try {
	await main();
} catch (error) {
	check('the install test ran to the end', false, error.message);
} finally {
	stopN8n();
	await new Promise((r) => setTimeout(r, 2000));
	rmSync(work, { recursive: true, force: true });
}

console.log(failures.length === 0 ? '\nAll install checks passed.' : `\n${failures.length} install check(s) failed.`);
process.exit(failures.length === 0 ? 0 : 1);
