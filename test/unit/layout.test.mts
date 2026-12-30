import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { INodeProperties, INodePropertyOptions } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';
import { MiroApi } from '../../credentials/MiroApi.credentials';
import { MiroTemplateBoardOAuth2Api } from '../../credentials/MiroTemplateBoardOAuth2Api.credentials';
import { MiroTemplateBoard } from '../../nodes/MiroTemplateBoard/MiroTemplateBoard.node';
import { MIRO_DEFAULTS } from '../helpers/fake-miro';

const root = join(__dirname, '..', '..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');
const pkg = JSON.parse(read('package.json'));
const readme = read('README.md');
const changelog = read('CHANGELOG.md');

const { description } = new MiroTemplateBoard();
const props = description.properties;
const byName = (name: string) => props.find((p) => p.name === name) as INodeProperties;
const subOptions = (name: string) => byName(name).options as INodeProperties[];
const choices = (property: INodeProperties) => property.options as INodePropertyOptions[];

describe('node layout', () => {
	it('has Resource, then Operation, then the working fields', () => {
		expect(props.map((p) => p.name)).toEqual([
			'resource',
			'operation',
			'authentication',
			'sourceBoard',
			'teamId',
			'boardName',
			'frameContent',
			'textOptions',
			'sharingOptions',
		]);
	});

	it('offers one resource, Board, and one operation with an action label', () => {
		expect(choices(byName('resource')).map((o) => o.value)).toEqual(['board']);
		const operations = choices(byName('operation'));
		expect(operations.map((o) => o.value)).toEqual(['createFromTemplate']);
		expect(operations[0].action).toBeTruthy();
	});

	it('shows every working field only for Board / Create From Template', () => {
		for (const property of props.filter((p) => !['resource', 'operation'].includes(p.name))) {
			expect(property.displayOptions, property.name).toEqual({
				show: { resource: ['board'], operation: ['createFromTemplate'] },
			});
		}
		expect(byName('operation').displayOptions).toEqual({ show: { resource: ['board'] } });
	});

	it('requires the fields every run needs', () => {
		for (const name of ['sourceBoard', 'teamId', 'boardName', 'frameContent']) {
			expect(byName(name).required, name).toBe(true);
		}
		for (const name of ['textOptions', 'sharingOptions']) {
			expect(byName(name).required, name).toBeFalsy();
			expect(byName(name).type).toBe('collection');
		}
	});

	it('is a single version, usable as a tool', () => {
		expect(description.version).toEqual([1]);
		expect(description.usableAsTool).toBe(true);
	});
});

describe.each(['textOptions', 'sharingOptions'])('%s collection', (name) => {
	it('lists its options alphabetically by display name', () => {
		const names = subOptions(name).map((o) => o.displayName);
		expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
	});

	it('has unique option names', () => {
		const names = subOptions(name).map((o) => o.name);
		expect(new Set(names).size).toBe(names.length);
	});

	it('starts every option on one of its own choices', () => {
		for (const option of subOptions(name)) {
			if (option.type === 'number') {
				const { minValue, maxValue } = option.typeOptions as { minValue: number; maxValue: number };
				expect(option.default as number).toBeGreaterThanOrEqual(minValue);
				expect(option.default as number).toBeLessThanOrEqual(maxValue);
			} else {
				expect(choices(option).map((c) => c.value), option.name).toContain(option.default);
			}
		}
	});

	it('has no empty-value choice, since an option that is not added already means "Miro default"', () => {
		for (const option of subOptions(name).filter((o) => o.type === 'options')) {
			for (const choice of choices(option)) expect(choice.value, `${option.name}/${choice.name}`).not.toBe('');
		}
	});

	it('lists its choices alphabetically by name', () => {
		for (const option of subOptions(name).filter((o) => o.type === 'options')) {
			const names = choices(option).map((c) => c.name);
			expect(names, option.name).toEqual([...names].sort((a, b) => a.localeCompare(b)));
		}
	});
});

describe('sharing options', () => {
	it('start on the default Miro documents for each setting', () => {
		for (const option of subOptions('sharingOptions')) {
			expect(option.default, option.name).toBe(MIRO_DEFAULTS[option.name as keyof typeof MIRO_DEFAULTS]);
		}
	});

	it('cover every setting Miro documents, and no others', () => {
		expect(subOptions('sharingOptions').map((o) => o.name).sort()).toEqual(Object.keys(MIRO_DEFAULTS).sort());
	});
});

describe('credentials', () => {
	const credentials = [new MiroApi(), new MiroTemplateBoardOAuth2Api()];

	it('have names that are unique and cannot clash with the ones n8n ships for Miro', () => {
		const names = credentials.map((c) => c.name);
		expect(new Set(names).size).toBe(names.length);
		for (const taken of ['miroOAuth2Api', 'miroMcpOAuth2Api']) expect(names).not.toContain(taken);
	});

	it('are all used by the node, and the node uses no other credential', () => {
		const used = (description.credentials ?? []).map((c) => c.name).sort();
		expect(used).toEqual(credentials.map((c) => c.name).sort());
	});

	it('are chosen by the Authentication setting', () => {
		const shown = Object.fromEntries(
			(description.credentials ?? []).map((c) => [c.name, c.displayOptions?.show?.authentication]),
		);
		expect(shown.miroApi).toEqual(['accessToken']);
		expect(shown.miroTemplateBoardOAuth2Api).toEqual(['oAuth2']);
		expect(choices(byName('authentication')).map((o) => o.value).sort()).toEqual(['accessToken', 'oAuth2']);
	});
});

describe('package.json', () => {
	it('keeps the identity n8n and npm expect', () => {
		expect(pkg.name).toMatch(/^n8n-nodes-/);
		expect(pkg.keywords).toContain('n8n-community-node-package');
		expect(pkg.license).toBe('MIT');
		expect(pkg.publishConfig).toEqual({ access: 'public' });
		expect(pkg.repository.url).toContain('github.com/Mo-Mo96/n8n-nodes-template-boards-for-miro');
	});

	it('ships nothing but the built files, without the build cache', () => {
		expect(pkg.files).toEqual(['dist', '!dist/tsconfig.tsbuildinfo']);
	});

	it('has no runtime dependencies, which n8n verification requires', () => {
		expect(pkg.dependencies).toBeUndefined();
	});

	it('points at nodes and credentials that exist in the source', () => {
		const toSource = (built: string) => built.replace(/^dist\//, '').replace(/\.js$/, '.ts');
		for (const built of [...pkg.n8n.nodes, ...pkg.n8n.credentials]) {
			expect(existsSync(join(root, toSource(built))), built).toBe(true);
		}
		expect(pkg.n8n.nodes).toHaveLength(1);
		expect(pkg.n8n.credentials).toHaveLength(2);
	});

	it('has a changelog entry for the current version at the top', () => {
		expect(changelog).toMatch(new RegExp(`^# Changelog\\s+## ${pkg.version.replace(/\./g, '\\.')} - \\d{4}-\\d{2}-\\d{2}`));
	});

	it('does not pin the CLI loosely', () => {
		expect(pkg.devDependencies['@n8n/node-cli']).toMatch(/^\d+\.\d+\.\d+$/);
	});
});

describe('README', () => {
	it('keeps the unofficial, not-affiliated disclaimer', () => {
		expect(readme).toMatch(/not affiliated with/i);
		expect(readme).toMatch(/unofficial/i);
	});

	it('documents every setting the node shows', () => {
		for (const property of props.filter((p) => !['resource', 'operation', 'authentication'].includes(p.name))) {
			expect(readme, property.displayName).toContain(property.displayName);
		}
		for (const option of subOptions('textOptions')) expect(readme, option.displayName).toContain(option.displayName);
	});

	it('does not mention settings that no longer exist', () => {
		for (const gone of ['Customize Sharing', 'Text Size', 'Keep Miro Default', 'Co-Owner']) {
			expect(readme).not.toContain(gone);
		}
	});

	it('does not claim to be officially supported or endorsed', () => {
		expect(readme).not.toMatch(/officially (supported|endorsed)/i);
	});
});

describe('example workflows', () => {
	const files = ['examples/customer-call-recap.workflow.json', 'examples/customer-call-recap-bullets.workflow.json'];

	describe.each(files)('%s', (file) => {
		const workflow = JSON.parse(read(file));
		const ours = workflow.nodes.filter((n: any) => n.type.startsWith(pkg.name));

		it('is valid and holds one node of this package', () => {
			expect(ours).toHaveLength(1);
			expect(ours[0].type).toBe(`${pkg.name}.miroTemplateBoard`);
		});

		it('only sets settings the node has, with values it accepts', () => {
			const parameters = ours[0].parameters;
			const known = props.map((p) => p.name);
			for (const key of Object.keys(parameters)) expect(known, key).toContain(key);

			expect(parameters.resource).toBe('board');
			expect(parameters.operation).toBe('createFromTemplate');
			expect(choices(byName('authentication')).map((o) => o.value)).toContain(parameters.authentication);

			for (const group of ['textOptions', 'sharingOptions']) {
				for (const [key, value] of Object.entries(parameters[group] ?? {})) {
					const option = subOptions(group).find((o) => o.name === key);
					expect(option, `${group}.${key}`).toBeTruthy();
					if (option!.type === 'options') expect(choices(option!).map((c) => c.value)).toContain(value);
				}
			}
		});

		it('fills in every required setting, leaving placeholders for the user to replace', () => {
			const parameters = ours[0].parameters;
			for (const name of ['sourceBoard', 'teamId', 'boardName', 'frameContent']) {
				expect(parameters[name], name).toBeTruthy();
			}
			expect(parameters.sourceBoard).toMatch(/^PASTE_/);
			expect(parameters.teamId).toMatch(/^PASTE_/);
		});

		it('names no real board, team or credential', () => {
			const text = read(file);
			expect(text).not.toMatch(/uXj[A-Za-z0-9_-]{6,}/);
			expect(text).not.toMatch(/\b\d{15,}\b/);
			expect(JSON.stringify(ours[0].credentials ?? {})).not.toMatch(/"id":"[^"]+"/);
		});
	});
});
