import { sleep } from 'n8n-workflow';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MiroTemplateBoard } from '../../nodes/MiroTemplateBoard/MiroTemplateBoard.node';
import { FakeMiro, type Failure, type FakeMiroOptions } from '../helpers/fake-miro';
import { baseParams, frameContent, makeContext } from '../helpers/context';

vi.mock('n8n-workflow', async (importOriginal) => {
	const actual = await importOriginal<typeof import('n8n-workflow')>();
	return { ...actual, sleep: vi.fn(async () => undefined) };
});

const node = new MiroTemplateBoard();

beforeEach(() => {
	vi.mocked(sleep).mockClear();
});

async function attempt(
	params: Record<string, unknown>,
	miro: FakeMiroOptions = {},
	continueOnFail = false,
) {
	const fake = new FakeMiro(miro);
	const call = () => node.execute.call(makeContext(fake, params, [{ json: {} }], { continueOnFail }));
	return { fake, call };
}

const nothingCreated = (fake: FakeMiro) => {
	expect(fake.copiedBoards).toHaveLength(0);
	expect(fake.requests.filter((r) => r.method !== 'GET')).toHaveLength(0);
};

describe('settings left empty', () => {
	it.each(['', '   ', '\n'])('stops when Source Board is %j, before calling Miro', async (value) => {
		const { fake, call } = await attempt(baseParams({ sourceBoard: value }));
		await expect(call()).rejects.toThrow('Source Board is empty');
		expect(fake.requests).toHaveLength(0);
	});

	it.each(['', '   '])('stops when Destination Team ID is %j and creates nothing', async (value) => {
		const { fake, call } = await attempt(baseParams({ teamId: value }));
		await expect(call()).rejects.toThrow('Destination Team ID is empty');
		nothingCreated(fake);
	});

	it.each(['', '   '])('stops when New Board Name is %j and creates nothing', async (value) => {
		const { fake, call } = await attempt(baseParams({ boardName: value }));
		await expect(call()).rejects.toThrow('New Board Name is empty');
		nothingCreated(fake);
	});
});

describe('frame content', () => {
	it('stops when a frame has no content, naming the frame', async () => {
		const { fake, call } = await attempt(
			baseParams({ frameContent: frameContent({ Summary: 'ok', 'Next Steps': '' }) }),
		);
		await expect(call()).rejects.toThrow(/no content for frame "Next Steps"/);
		expect(fake.requests).toHaveLength(0);
	});

	it.each([null, '   '])('treats %j as empty', async (value) => {
		const { fake, call } = await attempt(baseParams({ frameContent: frameContent({ Summary: value }) }));
		await expect(call()).rejects.toThrow(/Nothing was copied/);
		expect(fake.requests).toHaveLength(0);
	});

	it('stops when no frame content was provided at all', async () => {
		const { call } = await attempt(baseParams({ frameContent: { mappingMode: 'defineBelow', value: null } }));
		await expect(call()).rejects.toThrow(/no frame content was provided/);
	});

	it('stops when a mapped frame no longer exists on the source board', async () => {
		const { fake, call } = await attempt(baseParams({ frameContent: frameContent({ 'Old Frame': 'x' }) }));
		await expect(call()).rejects.toThrow(/"Old Frame" no longer exists on the source board/);
		nothingCreated(fake);
	});
});

describe('a source board that is not ready', () => {
	it.each([
		['has no frames', [], /no frames/],
		['has an untitled frame', [{ title: 'Summary' }, { title: '' }], /no title/],
		['has two frames with the same title', [{ title: 'Summary' }, { title: 'Summary' }], /used by 2 frames/],
	])('%s', async (_label, frames, message) => {
		const { fake, call } = await attempt(
			baseParams({ frameContent: frameContent({ Summary: 'x' }) }),
			{ sourceFrames: frames },
		);
		await expect(call()).rejects.toThrow(message);
		nothingCreated(fake);
	});

	it('is reported when the board link points at a board that does not exist', async () => {
		const { fake, call } = await attempt(baseParams({ sourceBoard: 'uMISSING=' }));
		await expect(call()).rejects.toThrow();
		nothingCreated(fake);
	});
});

describe('Miro refusing a request', () => {
	const stages: Array<[string, Failure['when']]> = [
		['reading the source board', (r) => r.method === 'GET' && /^\/boards\/uSOURCE1%3D$/.test(r.path)],
		['listing the source frames', (r) => r.method === 'GET' && r.path.includes('uSOURCE1') && r.path.endsWith('/items')],
		['copying the board', (r) => r.method === 'PUT'],
	];
	const statuses = [400, 401, 403, 404, 429, 500, 503];

	for (const [stage, when] of stages) {
		for (const status of statuses) {
			it(`${status} while ${stage} stops the run and creates nothing`, async () => {
				const { fake, call } = await attempt(baseParams(), { failures: [{ when, status }] });
				await expect(call()).rejects.toThrow();
				// The refused copy request itself is recorded, but no board exists and no text was posted.
				expect(fake.copiedBoards).toHaveLength(0);
				expect(fake.requests.filter((r) => r.method === 'POST')).toHaveLength(0);
				expect(fake.requests.filter((r) => r.method === 'DELETE')).toHaveLength(0);
			});
		}
	}

	it('explains that sharing settings may be the cause when the copy is refused with them set', async () => {
		const { call } = await attempt(baseParams({ sharingOptions: { access: 'view' } }), {
			failures: [{ when: (r) => r.method === 'PUT', status: 403 }],
		});
		await expect(call()).rejects.toThrow(/these sharing settings, so nothing was created/);
	});

	it('does not blame sharing settings when none were set', async () => {
		const { call } = await attempt(baseParams(), { failures: [{ when: (r) => r.method === 'PUT', status: 403 }] });
		await expect(call()).rejects.not.toThrow(/sharing settings/);
	});

	describe('after the board has been copied', () => {
		const failFilling = (status: number, times?: number): Failure => ({
			when: (r) => r.method === 'POST' && r.path.endsWith('/texts'),
			status,
			times,
		});

		for (const status of [400, 403, 429, 500]) {
			it(`${status} while filling keeps the board and says where it is`, async () => {
				const { fake, call } = await attempt(baseParams(), { failures: [failFilling(status)] });
				let error: any;
				await call().catch((e) => (error = e));
				expect(error?.message).toMatch(/Board was copied, but filling it failed/);
				expect(error?.description).toContain(fake.copiedBoards[0].id);
				expect(error?.description).toContain('https://miro.com/app/board/');
				expect(fake.copiedBoards).toHaveLength(1);
				expect(fake.requests.filter((r) => r.method === 'DELETE')).toHaveLength(0);
			});
		}

		it('lists the frames that were already filled when a later one fails', async () => {
			const fake = new FakeMiro({
				sourceFrames: [{ title: 'A' }, { title: 'B' }, { title: 'C' }],
				failures: [{ when: (r) => r.method === 'POST', status: 500, times: undefined }],
			});
			// Let the first text through, fail the rest.
			let posts = 0;
			const original = fake.request.bind(fake);
			fake.request = async (type, options) => {
				if (options.method === 'POST' && ++posts === 1) {
					const saved = (fake as any).options.failures;
					(fake as any).options.failures = [];
					try {
						return await original(type, options);
					} finally {
						(fake as any).options.failures = saved;
					}
				}
				return original(type, options);
			};
			const call = () =>
				node.execute.call(
					makeContext(fake, baseParams({ frameContent: frameContent({ A: 'a', B: 'b', C: 'c' }) })),
				);
			let error: any;
			await call().catch((e) => (error = e));
			expect(error?.description).toContain('Frames already filled: A.');
		});

		it('waits for the copy to settle, up to three looks', async () => {
			const { fake, call } = await attempt(baseParams(), { copySettlesAfter: 2 });
			const [output] = await call();
			expect(output).toHaveLength(1);
			expect(vi.mocked(sleep)).toHaveBeenCalledTimes(2);
			expect(fake.copiedBoards[0].texts).toHaveLength(2);
		});

		it('gives up when the frames never appear on the copy', async () => {
			const { fake, call } = await attempt(baseParams(), { copySettlesAfter: 99 });
			await expect(call()).rejects.toThrow(/No frame titled "Summary" on the copied board/);
			expect(vi.mocked(sleep)).toHaveBeenCalledTimes(2);
			expect(fake.copiedBoards).toHaveLength(1);
		});
	});
});

describe('continue on fail', () => {
	it('reports the problem as output for that item and carries on with the rest', async () => {
		const fake = new FakeMiro();
		const items = [{ json: {} }, { json: {} }, { json: {} }];
		const context = makeContext(
			fake,
			(i) => baseParams({ teamId: i === 1 ? '' : '3458764000000000001', boardName: `Board ${i}` }),
			items,
			{ continueOnFail: true },
		);
		const [output] = await node.execute.call(context);
		expect(output).toHaveLength(3);
		expect(output[0].json.boardName).toBe('Board 0');
		expect(output[1].json.error).toMatch(/Destination Team ID is empty/);
		expect(output[2].json.boardName).toBe('Board 2');
		expect(output.map((o) => o.pairedItem)).toEqual([{ item: 0 }, { item: 1 }, { item: 2 }]);
		expect(fake.copiedBoards).toHaveLength(2);
	});

	it('stops the whole run on the first problem when it is off', async () => {
		const fake = new FakeMiro();
		const context = makeContext(
			fake,
			(i) => baseParams({ teamId: i === 1 ? '' : '3458764000000000001' }),
			[{ json: {} }, { json: {} }, { json: {} }],
		);
		await expect(node.execute.call(context)).rejects.toThrow(/Destination Team ID is empty/);
		expect(fake.copiedBoards).toHaveLength(1);
	});

	it('reports a Miro error for one item and keeps going', async () => {
		const fake = new FakeMiro({
			failures: [{ when: (r) => r.method === 'PUT', status: 500, times: 1 }],
		});
		const context = makeContext(fake, baseParams(), [{ json: {} }, { json: {} }], { continueOnFail: true });
		const [output] = await node.execute.call(context);
		expect(output[0].json.error).toBeTruthy();
		expect(output[1].json.boardId).toMatch(/^uNEW/);
	});
});
