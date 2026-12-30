import { describe, expect, it } from 'vitest';
import {
	buildPolicy,
	extractBoardId,
	findTitleProblems,
	fitFontSize,
	framesByTitle,
	getAllFrames,
} from '../../nodes/MiroTemplateBoard/MiroTemplateBoard.node';
import { FakeMiro } from '../helpers/fake-miro';
import { makeContext, baseParams } from '../helpers/context';

describe('extractBoardId', () => {
	const cases: Array<[string, string, string]> = [
		['full link with trailing slash', 'https://miro.com/app/board/uXjVAbC123=/', 'uXjVAbC123='],
		['full link without trailing slash', 'https://miro.com/app/board/uXjVAbC123=', 'uXjVAbC123='],
		['link with query string', 'https://miro.com/app/board/uXjVAbC123=/?share_link_id=99', 'uXjVAbC123='],
		['link with moveToWidget query', 'https://miro.com/app/board/uXjVAbC123=/?moveToWidget=3458', 'uXjVAbC123='],
		['link with hash', 'https://miro.com/app/board/uXjVAbC123=/#frame', 'uXjVAbC123='],
		['link on another subdomain', 'https://eu.miro.com/app/board/uXjVAbC123=/', 'uXjVAbC123='],
		['bare ID', 'uXjVAbC123=', 'uXjVAbC123='],
		['bare ID with spaces around it', '  uXjVAbC123=  ', 'uXjVAbC123='],
		['link with spaces around it', '  https://miro.com/app/board/uXjVAbC123=/  ', 'uXjVAbC123='],
		['percent-encoded ID', 'https://miro.com/app/board/uXjVAbC123%3D/', 'uXjVAbC123='],
		['empty string', '', ''],
		['only spaces', '   ', ''],
	];
	it.each(cases)('%s', (_label, input, expected) => {
		expect(extractBoardId(input)).toBe(expected);
	});

	it('treats missing input as empty', () => {
		expect(extractBoardId(undefined as unknown as string)).toBe('');
		expect(extractBoardId(null as unknown as string)).toBe('');
	});

	it('does not throw on a stray percent sign', () => {
		expect(() => extractBoardId('abc%')).not.toThrow();
	});
});

describe('findTitleProblems', () => {
	const frame = (title: string) => ({ id: title, title, width: 1, height: 1 });

	it('reports nothing for unique titles', () => {
		expect(findTitleProblems([frame('A'), frame('B')])).toEqual([]);
	});
	it('reports a board without frames', () => {
		expect(findTitleProblems([])).toEqual(['The board has no frames.']);
	});
	it('reports untitled frames with a count', () => {
		expect(findTitleProblems([frame(''), frame(''), frame('A')])).toEqual(['2 frame(s) have no title.']);
	});
	it('reports duplicate titles with a count', () => {
		expect(findTitleProblems([frame('A'), frame('A'), frame('A'), frame('B')])).toEqual([
			'Title "A" is used by 3 frames.',
		]);
	});
	it('reports every kind of problem together', () => {
		const problems = findTitleProblems([frame(''), frame('A'), frame('A')]);
		expect(problems).toHaveLength(2);
	});
	it('is case sensitive', () => {
		expect(findTitleProblems([frame('a'), frame('A')])).toEqual([]);
	});
});

describe('framesByTitle', () => {
	it('groups frames by title so missing and ambiguous can be told apart', () => {
		const lookup = framesByTitle([
			{ id: '1', title: 'A', width: 1, height: 1 },
			{ id: '2', title: 'A', width: 1, height: 1 },
			{ id: '3', title: 'B', width: 1, height: 1 },
		]);
		expect(lookup.get('A')).toHaveLength(2);
		expect(lookup.get('B')).toHaveLength(1);
		expect(lookup.has('C')).toBe(false);
	});
});

describe('fitFontSize', () => {
	const sizes = [
		{ width: 200, height: 100 },
		{ width: 800, height: 600 },
		{ width: 1600, height: 1200 },
		{ width: 4000, height: 3000 },
		{ width: 100, height: 4000 },
		{ width: 4000, height: 100 },
	];
	const texts = ['', 'Hi', 'A short sentence.', 'word '.repeat(40), 'word '.repeat(400), 'x'.repeat(5000)];

	it('always returns a whole number between the minimum and the cap', () => {
		for (const { width, height } of sizes) {
			const cap = Math.max(12, Math.round(height * 0.08));
			for (const text of texts) {
				const size = fitFontSize(text, { id: 'f', title: 't', width, height });
				expect(Number.isInteger(size)).toBe(true);
				expect(size).toBeGreaterThanOrEqual(12);
				expect(size).toBeLessThanOrEqual(cap);
			}
		}
	});

	it('never grows when the text gets longer', () => {
		for (const { width, height } of sizes) {
			let previous = Infinity;
			for (const length of [0, 10, 50, 200, 800, 3200, 12800]) {
				const size = fitFontSize('word '.repeat(length / 5), { id: 'f', title: 't', width, height });
				expect(size).toBeLessThanOrEqual(previous);
				previous = size;
			}
		}
	});

	it('gives larger frames larger text for the same short text', () => {
		const small = fitFontSize('Hello', { id: 'f', title: 't', width: 400, height: 300 });
		const large = fitFontSize('Hello', { id: 'f', title: 't', width: 1600, height: 1200 });
		expect(large).toBeGreaterThan(small);
	});

	it('ignores HTML tags when measuring', () => {
		const frame = { id: 'f', title: 't', width: 800, height: 600 };
		expect(fitFontSize('<p>Hello world</p>', frame)).toBe(fitFontSize('Hello world', frame));
		expect(fitFontSize('<strong>Hello</strong> <em>world</em>', frame)).toBe(
			fitFontSize('Hello world', frame),
		);
	});

	it('counts paragraph breaks as new lines', () => {
		const frame = { id: 'f', title: 't', width: 800, height: 300 };
		const oneLine = fitFontSize('a b c d e f g h', frame);
		const manyLines = fitFontSize('<p>a</p><p>b</p><p>c</p><p>d</p><p>e</p><p>f</p><p>g</p><p>h</p>', frame);
		expect(manyLines).toBeLessThanOrEqual(oneLine);
	});

	it('uses the cap for empty text and the minimum for enormous text', () => {
		const frame = { id: 'f', title: 't', width: 800, height: 600 };
		expect(fitFontSize('', frame)).toBe(Math.round(600 * 0.08));
		expect(fitFontSize('word '.repeat(20000), frame)).toBe(12);
	});
});

describe('buildPolicy', () => {
	it('returns nothing when nothing was chosen', () => {
		expect(buildPolicy({})).toBeUndefined();
	});
	it('skips empty and missing values', () => {
		expect(buildPolicy({ access: '', teamAccess: undefined })).toBeUndefined();
	});
	it('puts link, team, organization and invite settings under sharingPolicy', () => {
		expect(
			buildPolicy({
				access: 'view',
				teamAccess: 'edit',
				organizationAccess: 'private',
				inviteToAccountAndBoardLinkAccess: 'no_access',
			}),
		).toEqual({
			sharingPolicy: {
				access: 'view',
				teamAccess: 'edit',
				organizationAccess: 'private',
				inviteToAccountAndBoardLinkAccess: 'no_access',
			},
		});
	});
	it('puts sharing, copy and collaboration settings under permissionsPolicy', () => {
		expect(
			buildPolicy({
				sharingAccess: 'owner_and_coowners',
				copyAccess: 'board_owner',
				collaborationToolsStartAccess: 'all_editors',
			}),
		).toEqual({
			permissionsPolicy: {
				sharingAccess: 'owner_and_coowners',
				copyAccess: 'board_owner',
				collaborationToolsStartAccess: 'all_editors',
			},
		});
	});
	it('can send both groups at once', () => {
		expect(buildPolicy({ access: 'comment', copyAccess: 'anyone' })).toEqual({
			sharingPolicy: { access: 'comment' },
			permissionsPolicy: { copyAccess: 'anyone' },
		});
	});
	it('ignores settings it does not know', () => {
		expect(buildPolicy({ somethingElse: 'x' })).toBeUndefined();
		expect(buildPolicy({ access: 'view', somethingElse: 'x' })).toEqual({
			sharingPolicy: { access: 'view' },
		});
	});
});

describe('getAllFrames', () => {
	it('follows the page cursor until the last page', async () => {
		const frames = Array.from({ length: 120 }, (_, i) => ({ title: `Frame ${i}` }));
		const fake = new FakeMiro({ sourceFrames: frames, pageSize: 50 });
		const context = makeContext(fake, baseParams());
		const result = await getAllFrames.call(context, fake.sourceBoardId);
		expect(result).toHaveLength(120);
		expect(fake.requestsFor('GET', /items$/)).toHaveLength(3);
	});
	it('trims titles', async () => {
		const fake = new FakeMiro({ sourceFrames: [{ title: '  Padded  ' }] });
		const result = await getAllFrames.call(makeContext(fake, baseParams()), fake.sourceBoardId);
		expect(result[0].title).toBe('Padded');
	});
	it('handles a board with no frames', async () => {
		const fake = new FakeMiro({ sourceFrames: [] });
		const result = await getAllFrames.call(makeContext(fake, baseParams()), fake.sourceBoardId);
		expect(result).toEqual([]);
	});
});
