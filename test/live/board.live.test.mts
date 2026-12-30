// Runs the node against the REAL Miro API. It creates boards in a test team and deletes them again.
//
//   read -rs MIRO_TEST_TOKEN && export MIRO_TEST_TOKEN        # type the token; it is not echoed or saved
//   export MIRO_TEST_SOURCE_BOARD='https://miro.com/app/board/...'   # a small template with titled frames
//   export MIRO_TEST_TEAM_ID='...'                                    # a team that is safe to test in
//   npm run test:live
//
// The token is only ever read from the environment. It is never printed, logged or written to a file.
// Set MIRO_TEST_ALL_OPTIONS=1 to also try every sharing value (about 24 extra boards, all deleted).
// Add MIRO_TEST_OPTION=copyAccess (any sharing option's name) to try just that one option.
import type { INodeProperties, INodePropertyOptions } from 'n8n-workflow';
import { afterAll, describe, expect, it } from 'vitest';
import { MiroTemplateBoard, extractBoardId } from '../../nodes/MiroTemplateBoard/MiroTemplateBoard.node';
import { baseParams, makeContext } from '../helpers/context';
import type { FakeMiro } from '../helpers/fake-miro';

const token = process.env.MIRO_TEST_TOKEN;
const source = process.env.MIRO_TEST_SOURCE_BOARD;
const teamId = process.env.MIRO_TEST_TEAM_ID;
const enabled = Boolean(token && source && teamId);
const PREFIX = 'n8n-node live test';

const node = new MiroTemplateBoard();
const created: string[] = [];

// The same call the node makes through n8n, done with plain fetch and the token from the environment.
const miro = {
	async request(
		_credentialType: string,
		options: { method: string; url: string; qs?: Record<string, unknown>; body?: unknown },
	) {
		const url = new URL(options.url);
		for (const [key, value] of Object.entries(options.qs ?? {})) url.searchParams.set(key, String(value));
		const response = await fetch(url, {
			method: options.method,
			headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json' },
			body: options.body === undefined ? undefined : JSON.stringify(options.body),
		});
		const text = await response.text();
		const data = text ? JSON.parse(text) : {};
		if (!response.ok) {
			const message = data.message ?? `Miro responded with ${response.status}`;
			throw Object.assign(new Error(message), { httpCode: String(response.status), description: message });
		}
		return data;
	},
};

async function copy(params: Record<string, unknown>) {
	const context = makeContext(miro as unknown as FakeMiro, baseParams({ sourceBoard: source, teamId, ...params }));
	const [output] = await node.execute.call(context);
	const id = output[0].json.boardId as string;
	created.push(id);
	return output[0].json;
}

const nameOf = (label: string) => `${PREFIX} ${label} ${new Date().toISOString()}`.slice(0, 60);

afterAll(async () => {
	// Only boards this run created, and only if they still carry the test prefix.
	for (const id of created) {
		try {
			const board = await miro.request('', { method: 'GET', url: `https://api.miro.com/v2/boards/${encodeURIComponent(id)}` });
			if (String(board.name).startsWith(PREFIX)) {
				await miro.request('', { method: 'DELETE', url: `https://api.miro.com/v2/boards/${encodeURIComponent(id)}` });
			}
		} catch (error) {
			console.warn(`Could not delete test board ${id}: ${(error as Error).message}`);
		}
	}
}, 600_000);

describe.skipIf(!enabled)('against the real Miro API', () => {
	let frameTitles: string[] = [];

	it('can read the template board and its frames', async () => {
		const id = extractBoardId(source!);
		const page = await miro.request('', {
			method: 'GET',
			url: `https://api.miro.com/v2/boards/${encodeURIComponent(id)}/items`,
			qs: { type: 'frame', limit: 50 },
		});
		frameTitles = (page.data as Array<{ data: { title: string } }>).map((f) => f.data.title.trim());
		expect(frameTitles.length).toBeGreaterThan(0);
		expect(new Set(frameTitles).size, 'frame titles on the template must be unique').toBe(frameTitles.length);
		expect(frameTitles.every(Boolean), 'every template frame needs a title').toBe(true);
	});

	const content = () => Object.fromEntries(frameTitles.map((t) => [t, `Live test text for ${t}`]));
	const mapping = () => ({ mappingMode: 'defineBelow', value: content(), matchingColumns: [], schema: [] });

	it('copies the template, names it and fills every frame', async () => {
		const result = await copy({ boardName: nameOf('basic'), frameContent: mapping() });
		expect(result.boardUrl).toMatch(/^https:\/\/miro\.com\/app\/board\//);
		expect(result.populatedFrames).toHaveLength(frameTitles.length);

		const texts = await miro.request('', {
			method: 'GET',
			url: `https://api.miro.com/v2/boards/${encodeURIComponent(result.boardId as string)}/items`,
			qs: { type: 'text', limit: 50 },
		});
		const found = (texts.data as Array<{ data: { content: string } }>).map((t) => t.data.content);
		for (const title of frameTitles) expect(found.some((c) => c.includes(`Live test text for ${title}`))).toBe(true);
	});

	it('uses a fixed font size when one is given', async () => {
		const result = await copy({
			boardName: nameOf('font'),
			frameContent: mapping(),
			textOptions: { fontSize: 40, fontFamily: 'roboto', textAlign: 'center' },
		});
		const texts = await miro.request('', {
			method: 'GET',
			url: `https://api.miro.com/v2/boards/${encodeURIComponent(result.boardId as string)}/items`,
			qs: { type: 'text', limit: 50 },
		});
		for (const item of texts.data as Array<{ style: Record<string, string> }>) {
			expect(item.style.fontSize).toBe('40');
			expect(item.style.fontFamily).toBe('roboto');
			expect(item.style.textAlign).toBe('center');
		}
	});

	it('reports a clear error for a team that does not exist, and creates nothing', async () => {
		const before = created.length;
		await expect(copy({ teamId: '1', boardName: nameOf('badteam'), frameContent: mapping() })).rejects.toThrow();
		expect(created.length).toBe(before);
	});

	const allOptions = process.env.MIRO_TEST_ALL_OPTIONS === '1';
	const sharing = (node.description.properties.find((p) => p.name === 'sharingOptions') as INodeProperties)
		.options as INodeProperties[];

	// Not every Miro plan allows every setting, so this reports what the real API said instead of failing.
	it.skipIf(!allOptions)('reports which sharing values your Miro plan accepts', async () => {
		const only = process.env.MIRO_TEST_OPTION;
		const rows: Array<{ option: string; value: string; result: string }> = [];
		const reasons: string[] = [];
		for (const option of sharing.filter((o) => !only || o.name === only)) {
			for (const choice of option.options as INodePropertyOptions[]) {
				try {
					await copy({
						boardName: nameOf(`${option.name}`),
						frameContent: mapping(),
						sharingOptions: { [option.name]: choice.value },
					});
					rows.push({ option: option.displayName, value: String(choice.value), result: 'accepted' });
				} catch (error) {
					// The node's own message is generic; Miro's actual reason is on the error's cause.
					const reason = (error as { cause?: Error }).cause?.message ?? (error as Error).message;
					rows.push({ option: option.displayName, value: String(choice.value), result: 'refused' });
					reasons.push(`${option.displayName} = ${choice.value}: ${reason}`);
				}
			}
		}
		console.table(rows);
		if (reasons.length > 0) console.log(`What Miro said when it refused:\n${reasons.join('\n')}`);
		expect(rows.length).toBeGreaterThan(0);
	});
});

describe.skipIf(enabled)('live test setup', () => {
	it('is skipped until MIRO_TEST_TOKEN, MIRO_TEST_SOURCE_BOARD and MIRO_TEST_TEAM_ID are set', () => {
		expect(enabled).toBe(false);
	});
});
