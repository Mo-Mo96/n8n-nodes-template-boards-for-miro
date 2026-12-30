import type { IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { FakeMiro } from './fake-miro';

export type Params = Record<string, unknown>;

export interface ContextOptions {
	authentication?: 'accessToken' | 'oAuth2';
	continueOnFail?: boolean;
}

// What n8n stores in the "frameContent" mapping field.
export function frameContent(values: Record<string, string | null>) {
	return {
		mappingMode: 'defineBelow',
		value: values,
		matchingColumns: [],
		schema: [],
		attemptToConvertTypes: false,
		convertFieldsToString: false,
	};
}

export function baseParams(overrides: Params = {}): Params {
	return {
		resource: 'board',
		operation: 'createFromTemplate',
		authentication: 'accessToken',
		sourceBoard: 'https://miro.com/app/board/uSOURCE1=/',
		teamId: '3458764000000000001',
		boardName: 'Call with Acme',
		frameContent: frameContent({ Summary: 'Went well', 'Next Steps': 'Send quote' }),
		textOptions: {},
		sharingOptions: {},
		...overrides,
	};
}

// A minimal stand-in for the object n8n passes to execute(). `params` can be one set of values for
// every item, or a function that returns the values for a given item.
export function makeContext(
	fake: FakeMiro,
	params: Params | ((itemIndex: number) => Params),
	items: INodeExecutionData[] = [{ json: {} }],
	options: ContextOptions = {},
): IExecuteFunctions {
	const authentication = options.authentication ?? 'accessToken';
	const resolve = (itemIndex: number): Params => (typeof params === 'function' ? params(itemIndex) : params);

	const context = {
		getInputData: () => items,
		getNodeParameter: (name: string, itemIndex: number, fallback?: unknown) => {
			const values = resolve(itemIndex);
			if (name in values) return values[name];
			if (fallback !== undefined) return fallback;
			throw new Error(`Test setup: parameter "${name}" was not provided`);
		},
		getNode: () => ({
			id: 'test-node',
			name: 'Template Board for Miro',
			type: 'n8n-nodes-template-boards-for-miro.miroTemplateBoard',
			typeVersion: 1,
			position: [0, 0],
			parameters: { authentication },
		}),
		continueOnFail: () => options.continueOnFail ?? false,
		helpers: {
			httpRequestWithAuthentication: (credentialType: string, requestOptions: any) =>
				fake.request(credentialType, requestOptions),
		},
	};
	return context as unknown as IExecuteFunctions;
}
