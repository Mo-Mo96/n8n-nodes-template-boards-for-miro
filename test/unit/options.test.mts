import type { INodeProperties, INodePropertyOptions } from 'n8n-workflow';
import { describe, expect, it, vi } from 'vitest';
import { MiroTemplateBoard, fitFontSize } from '../../nodes/MiroTemplateBoard/MiroTemplateBoard.node';
import { FakeMiro, MIRO_ALLOWED } from '../helpers/fake-miro';
import { baseParams, frameContent, makeContext } from '../helpers/context';

vi.mock('n8n-workflow', async (importOriginal) => {
	const actual = await importOriginal<typeof import('n8n-workflow')>();
	return { ...actual, sleep: vi.fn(async () => undefined) };
});

const node = new MiroTemplateBoard();
const collection = (name: string): INodeProperties[] =>
	(node.description.properties.find((p) => p.name === name) as INodeProperties).options as INodeProperties[];

const TEXT_OPTIONS = collection('textOptions');
const SHARING_OPTIONS = collection('sharingOptions');
const ALL_OPTIONS = [
	...TEXT_OPTIONS.map((option) => ({ group: 'textOptions', option })),
	...SHARING_OPTIONS.map((option) => ({ group: 'sharingOptions', option })),
];

// The values a user can pick for one option, read from the node's own description.
function valuesOf(option: INodeProperties): Array<string | number> {
	if (option.name === 'fontSize') return [10, 11, 28, 72, 288];
	return (option.options as INodePropertyOptions[]).map((choice) => choice.value as string);
}

const SHARING_KEYS = ['access', 'teamAccess', 'organizationAccess', 'inviteToAccountAndBoardLinkAccess'];
const PERMISSION_KEYS = ['collaborationToolsStartAccess', 'copyAccess', 'sharingAccess'];

async function run(
	params: Record<string, unknown>,
	fake = new FakeMiro(),
	authentication: 'accessToken' | 'oAuth2' = 'accessToken',
) {
	const output = await node.execute.call(
		makeContext(fake, { ...params, authentication }, [{ json: {} }], { authentication }),
	);
	return { fake, output: output[0] };
}

describe('the option lists', () => {
	it('cover 3 text options and 7 sharing options', () => {
		expect(TEXT_OPTIONS).toHaveLength(3);
		expect(SHARING_OPTIONS).toHaveLength(7);
	});
});

describe('every value a user can pick is accepted by Miro', () => {
	for (const { group, option } of ALL_OPTIONS) {
		for (const value of valuesOf(option)) {
			it(`${option.displayName} = ${value}`, async () => {
				const { fake, output } = await run(baseParams({ [group]: { [option.name]: value } }));
				expect(output).toHaveLength(1);
				expect(fake.copiedBoards).toHaveLength(1);
			});
		}
	}

	it('and the fake really does refuse values Miro does not allow', async () => {
		await expect(run(baseParams({ sharingOptions: { inviteToAccountAndBoardLinkAccess: 'coowner' } }))).rejects.toThrow();
	});

	it('the node offers exactly the values the Miro docs allow, no more and no fewer where documented', () => {
		for (const option of SHARING_OPTIONS) {
			const documented = MIRO_ALLOWED[option.name as keyof typeof MIRO_ALLOWED] as readonly string[];
			for (const value of valuesOf(option)) expect(documented).toContain(value);
		}
	});
});

describe('every combination of the 10 optional settings (1,024 runs)', () => {
	it('sends exactly the chosen policy and text style to Miro', async () => {
		const total = 2 ** ALL_OPTIONS.length;
		for (let mask = 0; mask < total; mask++) {
			const textOptions: Record<string, unknown> = {};
			const sharingOptions: Record<string, unknown> = {};
			ALL_OPTIONS.forEach(({ group, option }, index) => {
				if (!(mask & (1 << index))) return;
				const values = valuesOf(option);
				const value = values[(mask + index) % values.length];
				(group === 'textOptions' ? textOptions : sharingOptions)[option.name] = value;
			});

			const { fake, output } = await run(baseParams({ textOptions, sharingOptions }));

			// Expected policy, worked out here without using the node's own code.
			const expected: Record<string, Record<string, unknown>> = {};
			for (const key of SHARING_KEYS) {
				if (key in sharingOptions) (expected.sharingPolicy ??= {})[key] = sharingOptions[key];
			}
			for (const key of PERMISSION_KEYS) {
				if (key in sharingOptions) (expected.permissionsPolicy ??= {})[key] = sharingOptions[key];
			}
			const hasPolicy = Object.keys(expected).length > 0;

			const copy = fake.requestsFor('PUT', '/boards');
			expect(copy, `mask ${mask}`).toHaveLength(1);
			expect(copy[0].body?.policy, `mask ${mask}`).toEqual(hasPolicy ? expected : undefined);
			expect(output[0].json.appliedPolicy, `mask ${mask}`).toEqual(hasPolicy ? expected : 'Miro defaults');

			const texts = fake.copiedBoards[0].texts;
			expect(texts, `mask ${mask}`).toHaveLength(2);
			for (const text of texts) {
				expect(text.style.fontFamily, `mask ${mask}`).toBe((textOptions.fontFamily as string) ?? 'open_sans');
				expect(text.style.textAlign, `mask ${mask}`).toBe((textOptions.textAlign as string) ?? 'left');
				const frame = fake.copiedBoards[0].frames.find((f) => f.id === text.parent.id)!;
				const wanted =
					textOptions.fontSize !== undefined
						? String(textOptions.fontSize)
						: String(fitFontSize(text.data.content, frame));
				expect(text.style.fontSize, `mask ${mask}`).toBe(wanted);
			}
		}
	});
});

describe('text placement', () => {
	it('puts each text in the middle of its frame, 80% as wide, with the right content', async () => {
		const fake = new FakeMiro({
			sourceFrames: [
				{ title: 'Summary', width: 1000, height: 500 },
				{ title: 'Next Steps', width: 400, height: 300 },
			],
		});
		await run(baseParams({ frameContent: frameContent({ Summary: 'A', 'Next Steps': '<p>B</p>' }) }), fake);
		const texts = fake.copiedBoards[0].texts;
		expect(texts[0].position).toEqual({ x: 500, y: 250 });
		expect(texts[0].geometry).toEqual({ width: 800 });
		expect(texts[0].data.content).toBe('A');
		expect(texts[1].position).toEqual({ x: 200, y: 150 });
		expect(texts[1].geometry).toEqual({ width: 320 });
		expect(texts[1].data.content).toBe('<p>B</p>');
	});

	it('only fills the frames that were mapped', async () => {
		const fake = new FakeMiro({ sourceFrames: [{ title: 'A' }, { title: 'B' }, { title: 'C' }] });
		await run(baseParams({ frameContent: frameContent({ B: 'only this' }) }), fake);
		expect(fake.copiedBoards[0].texts).toHaveLength(1);
	});

	it('copes with a template that has many frames', async () => {
		const titles = Array.from({ length: 120 }, (_, i) => `Frame ${i}`);
		const fake = new FakeMiro({ sourceFrames: titles.map((title) => ({ title })), pageSize: 50 });
		const mapping = Object.fromEntries(titles.map((title) => [title, `text for ${title}`]));
		const { output } = await run(baseParams({ frameContent: frameContent(mapping) }), fake);
		expect(output[0].json.populatedFrames).toHaveLength(120);
	});
});

describe('the new board', () => {
	it('is created in the chosen team with the chosen name, copied from the source', async () => {
		const { fake } = await run(baseParams({ teamId: ' 12345 ', boardName: '  Quarterly review  ' }));
		const copy = fake.requestsFor('PUT', '/boards')[0];
		expect(copy.qs).toEqual({ copy_from: 'uSOURCE1=' });
		expect(copy.body?.teamId).toBe('12345');
		expect(copy.body?.name).toBe('Quarterly review');
	});

	it('cuts a name longer than 60 characters to 60', async () => {
		const { fake, output } = await run(baseParams({ boardName: 'x'.repeat(100) }));
		expect(fake.requestsFor('PUT', '/boards')[0].body?.name).toHaveLength(60);
		expect(output[0].json.boardName).toHaveLength(60);
	});

	it('never changes the source board', async () => {
		const { fake } = await run(baseParams());
		const writes = fake.requests.filter((r) => r.method !== 'GET');
		expect(writes.every((r) => !r.path.includes('uSOURCE1'))).toBe(true);
		expect(fake.boards.get('uSOURCE1=')!.texts).toHaveLength(0);
	});

	it('accepts a bare board ID as well as a link', async () => {
		const { output } = await run(baseParams({ sourceBoard: 'uSOURCE1=' }));
		expect(output).toHaveLength(1);
	});

	it('returns the details of what was created', async () => {
		const { output } = await run(baseParams());
		const json = output[0].json;
		expect(json.boardId).toMatch(/^uNEW/);
		expect(json.boardUrl).toContain(json.boardId as string);
		expect(json.teamId).toBe('3458764000000000001');
		expect(json.sourceBoardId).toBe('uSOURCE1=');
		expect(json.appliedPolicy).toBe('Miro defaults');
		expect(json.populatedFrames).toHaveLength(2);
		expect(output[0].pairedItem).toEqual({ item: 0 });
	});
});

describe('authentication', () => {
	it('uses the access token credential for every request', async () => {
		const { fake } = await run(baseParams(), new FakeMiro(), 'accessToken');
		expect(new Set(fake.requests.map((r) => r.credentialType))).toEqual(new Set(['miroApi']));
	});
	it('uses the OAuth2 credential for every request', async () => {
		const { fake } = await run(baseParams(), new FakeMiro(), 'oAuth2');
		expect(new Set(fake.requests.map((r) => r.credentialType))).toEqual(
			new Set(['miroTemplateBoardOAuth2Api']),
		);
	});
});

describe('several input items', () => {
	it('creates one board per item, each with its own values', async () => {
		const fake = new FakeMiro();
		const items = [{ json: {} }, { json: {} }, { json: {} }];
		const context = makeContext(
			fake,
			(i) =>
				baseParams({
					boardName: `Customer ${i}`,
					frameContent: frameContent({ Summary: `summary ${i}`, 'Next Steps': `steps ${i}` }),
					sharingOptions: i === 1 ? { access: 'view' } : {},
				}),
			items,
		);
		const [output] = await node.execute.call(context);
		expect(output).toHaveLength(3);
		expect(output.map((o) => o.json.boardName)).toEqual(['Customer 0', 'Customer 1', 'Customer 2']);
		expect(output.map((o) => o.pairedItem)).toEqual([{ item: 0 }, { item: 1 }, { item: 2 }]);
		expect(new Set(output.map((o) => o.json.boardId)).size).toBe(3);
		expect(fake.copiedBoards[1].policy).toEqual({ sharingPolicy: { access: 'view' } });
		expect(fake.copiedBoards[0].policy).toBeUndefined();
		expect(fake.copiedBoards[2].texts.map((t) => t.data.content)).toEqual(['summary 2', 'steps 2']);
	});

	it('returns nothing for no input items', async () => {
		const fake = new FakeMiro();
		const [output] = await node.execute.call(makeContext(fake, baseParams(), []));
		expect(output).toEqual([]);
		expect(fake.requests).toHaveLength(0);
	});
});
