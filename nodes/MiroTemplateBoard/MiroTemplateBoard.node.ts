import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestMethods,
	JsonObject,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	ResourceMapperFields,
	ResourceMapperValue,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError, sleep } from 'n8n-workflow';

const MIRO_API = 'https://api.miro.com/v2';

type MiroContext = IExecuteFunctions | ILoadOptionsFunctions;

interface Frame {
	id: string;
	title: string;
	width: number;
	height: number;
}

interface PopulatedFrame {
	title: string;
	frameId: string;
	textId: string;
}

// Accepts a full board link (https://miro.com/app/board/uXjVAbC123=/) or a bare board ID.
export function extractBoardId(input: string): string {
	const trimmed = (input ?? '').trim();
	const match = trimmed.match(/\/board\/([^/?#]+)/);
	const raw = match ? match[1] : trimmed;
	try {
		return decodeURIComponent(raw);
	} catch {
		// Not valid percent-encoding (for example a stray "%"): use the text as typed.
		return raw;
	}
}

// Sends one authenticated request to the Miro API using the saved "Miro API" credential.
export async function miroRequest(
	this: MiroContext,
	method: IHttpRequestMethods,
	path: string,
	qs: IDataObject = {},
	body?: IDataObject,
): Promise<IDataObject> {
	// Use whichever credential type the user picked in the node's Authentication setting.
	const credentialType =
		this.getNode().parameters.authentication === 'oAuth2'
			? 'miroTemplateBoardOAuth2Api'
			: 'miroApi';
	return (await this.helpers.httpRequestWithAuthentication.call(this, credentialType, {
		method,
		url: `${MIRO_API}${path}`,
		qs,
		body,
		json: true,
	})) as IDataObject;
}

// Returns every frame on a board, following Miro's page cursor until there are no more pages.
export async function getAllFrames(this: MiroContext, boardId: string): Promise<Frame[]> {
	const frames: Frame[] = [];
	let cursor: string | undefined;
	do {
		const qs: IDataObject = { type: 'frame', limit: 50 };
		if (cursor) qs.cursor = cursor;
		const page = await miroRequest.call(
			this,
			'GET',
			`/boards/${encodeURIComponent(boardId)}/items`,
			qs,
		);
		for (const item of (page.data as IDataObject[]) ?? []) {
			const data = (item.data as IDataObject) ?? {};
			const geometry = (item.geometry as IDataObject) ?? {};
			frames.push({
				id: item.id as string,
				title: ((data.title as string) ?? '').trim(),
				width: Number(geometry.width) || 800,
				height: Number(geometry.height) || 600,
			});
		}
		cursor = page.cursor as string | undefined;
	} while (cursor);
	return frames;
}

// Lists anything about the frame titles that would make title-based mapping ambiguous.
export function findTitleProblems(frames: Frame[]): string[] {
	const counts: Record<string, number> = {};
	for (const frame of frames) counts[frame.title] = (counts[frame.title] ?? 0) + 1;

	const problems: string[] = [];
	if (frames.length === 0) problems.push('The board has no frames.');
	if (counts[''] > 0) problems.push(`${counts['']} frame(s) have no title.`);
	for (const [title, count] of Object.entries(counts)) {
		if (title && count > 1) problems.push(`Title "${title}" is used by ${count} frames.`);
	}
	return problems;
}

// Groups frames by title, so we can tell "missing" (0) from "ambiguous" (2+).
export function framesByTitle(frames: Frame[]): Map<string, Frame[]> {
	const lookup = new Map<string, Frame[]>();
	for (const frame of frames) {
		lookup.set(frame.title, [...(lookup.get(frame.title) ?? []), frame]);
	}
	return lookup;
}

// Picks a font size that scales with the frame: the largest size, up to a cap of 8% of the frame's
// height, at which the text still fits inside the frame's text box (80% of its width and height).
// Line count is estimated (average character width ~0.55 x the font size, line height ~1.3 x the
// font size), so it is a good fit rather than an exact one.
export function fitFontSize(content: string, frame: Frame): number {
	const MIN_SIZE = 12;
	const maxSize = Math.max(MIN_SIZE, Math.round(frame.height * 0.08));
	const boxWidth = frame.width * 0.8;
	const boxHeight = frame.height * 0.8;

	// Paragraph breaks (<p>, <br> or newlines) start a new line; any other tags are ignored.
	const paragraphs = content
		.replace(/<\/p>|<br\s*\/?>/gi, '\n')
		.replace(/<[^>]*>/g, '')
		.split('\n')
		.filter((line) => line.trim() !== '');
	if (paragraphs.length === 0) return maxSize;

	for (let size = maxSize; size > MIN_SIZE; size--) {
		const charsPerLine = Math.max(1, Math.floor(boxWidth / (size * 0.55)));
		const lines = paragraphs.reduce(
			(sum, line) => sum + Math.max(1, Math.ceil(line.length / charsPerLine)),
			0,
		);
		if (lines * size * 1.3 <= boxHeight) return size;
	}
	return MIN_SIZE;
}

// Turns the optional sharing dropdowns into Miro's policy object.
// Only settings the user added are present, so only real choices are sent.
// Returns undefined when nothing was set, so the copy request has no policy at all.
export function buildPolicy(sharing: IDataObject): IDataObject | undefined {
	const sharingKeys = [
		'access',
		'teamAccess',
		'organizationAccess',
		'inviteToAccountAndBoardLinkAccess',
	];
	const permissionKeys = ['sharingAccess', 'copyAccess', 'collaborationToolsStartAccess'];

	const pick = (keys: string[]): IDataObject | undefined => {
		const picked: IDataObject = {};
		for (const key of keys)
			if (sharing[key] !== undefined && sharing[key] !== '') picked[key] = sharing[key];
		return Object.keys(picked).length > 0 ? picked : undefined;
	};

	const sharingPolicy = pick(sharingKeys);
	const permissionsPolicy = pick(permissionKeys);
	if (!sharingPolicy && !permissionsPolicy) return undefined;

	const policy: IDataObject = {};
	if (sharingPolicy) policy.sharingPolicy = sharingPolicy;
	if (permissionsPolicy) policy.permissionsPolicy = permissionsPolicy;
	return policy;
}

// The fields below belong to the one operation this node has. n8n also adds its own "Custom API Call"
// operation, and tying the fields to this one keeps them hidden when that is picked.
const createFromTemplateOnly = { show: { resource: ['board'], operation: ['createFromTemplate'] } };

export class MiroTemplateBoard implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Template Board for Miro',
		name: 'miroTemplateBoard',
		icon: { light: 'file:template-board.svg', dark: 'file:template-board.svg' },
		group: ['transform'],
		version: [1],
		subtitle: 'Copy and fill a template board',
		description: 'Copy a Miro board and fill its frames with workflow data',
		defaults: {
			name: 'Template Board for Miro',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [
			{
				name: 'miroApi',
				required: true,
				displayOptions: { show: { authentication: ['accessToken'] } },
			},
			{
				name: 'miroTemplateBoardOAuth2Api',
				required: true,
				displayOptions: { show: { authentication: ['oAuth2'] } },
			},
		],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [{ name: 'Board', value: 'board' }],
				default: 'board',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['board'] } },
				options: [
					{
						name: 'Create From Template',
						value: 'createFromTemplate',
						action: 'Create a board from a template',
						description: 'Copy a template board and fill its frames with workflow data',
					},
				],
				default: 'createFromTemplate',
			},
			{
				displayName: 'Authentication',
				name: 'authentication',
				displayOptions: createFromTemplateOnly,
				type: 'options',
				options: [
					{ name: 'Access Token', value: 'accessToken' },
					{ name: 'OAuth2', value: 'oAuth2' },
				],
				default: 'accessToken',
			},
			{
				displayName: 'Source Board',
				name: 'sourceBoard',
				displayOptions: createFromTemplateOnly,
				type: 'string',
				required: true,
				default: '',
				placeholder: 'https://miro.com/app/board/uXjVAbC123=/',
				description:
					'Link to (or ID of) the Miro board to use as the template. It is never changed.',
			},
			{
				displayName: 'Destination Team ID',
				name: 'teamId',
				displayOptions: createFromTemplateOnly,
				type: 'string',
				required: true,
				default: '',
				placeholder: '3458764512345678901',
				description: 'ID of the Miro team where new boards are created',
			},
			{
				displayName: 'New Board Name',
				name: 'boardName',
				displayOptions: createFromTemplateOnly,
				type: 'string',
				required: true,
				default: '',
				placeholder: 'Call with {{ $json.customer }}',
				description: 'Name for each new board (max 60 characters)',
			},
			{
				displayName: 'Frame Content',
				name: 'frameContent',
				displayOptions: createFromTemplateOnly,
				type: 'resourceMapper',
				noDataExpression: true,
				default: {
					mappingMode: 'defineBelow',
					value: null,
				},
				required: true,
				typeOptions: {
					loadOptionsDependsOn: ['sourceBoard'],
					resourceMapper: {
						resourceMapperMethod: 'getFrameFields',
						mode: 'add',
						valuesLabel: 'Frame Content',
						fieldWords: {
							singular: 'frame',
							plural: 'frames',
						},
						addAllFields: true,
						multiKeyMatch: false,
						supportAutoMap: false,
						noFieldsError: 'Enter a Source Board link above to load its frames.',
					},
				},
			},
			{
				displayName: 'Text Options',
				name: 'textOptions',
				displayOptions: createFromTemplateOnly,
				type: 'collection',
				placeholder: 'Add Text Option',
				default: {},
				description:
					'How the text placed in each frame looks. Without a Font Size, the size is fitted to each frame.',
				options: [
					{
						displayName: 'Font',
						name: 'fontFamily',
						type: 'options',
						default: 'open_sans',
						description: 'Font used for the text placed in each frame',
						options: [
							{ name: 'Arial', value: 'arial' },
							{ name: 'Georgia', value: 'georgia' },
							{ name: 'IBM Plex Sans', value: 'plex_sans' },
							{ name: 'Noto Sans', value: 'noto_sans' },
							{ name: 'Open Sans', value: 'open_sans' },
							{ name: 'PT Sans', value: 'pt_sans' },
							{ name: 'Roboto', value: 'roboto' },
							{ name: 'Times New Roman', value: 'times_new_roman' },
						],
					},
					{
						displayName: 'Font Size',
						name: 'fontSize',
						type: 'number',
						typeOptions: { minValue: 10, maxValue: 288 },
						default: 28,
						description:
							'Use this font size in every frame. When not set, the largest readable size that fits is picked for each frame, based on its size and the text length.',
					},
					{
						displayName: 'Text Alignment',
						name: 'textAlign',
						type: 'options',
						default: 'left',
						description: 'How the text is aligned inside its text box',
						options: [
							{ name: 'Center', value: 'center' },
							{ name: 'Left', value: 'left' },
							{ name: 'Right', value: 'right' },
						],
					},
				],
			},
			{
				displayName: 'Sharing Options',
				name: 'sharingOptions',
				displayOptions: createFromTemplateOnly,
				type: 'collection',
				placeholder: 'Add Sharing Option',
				default: {},
				description:
					"Access rules to set on each new board. Settings you don't add follow Miro's defaults and your team or organization settings.",
				options: [
					{
						displayName: 'Anyone With the Link',
						name: 'access',
						type: 'options',
						default: 'private',
						description: 'What people outside the team can do if they have the board link',
						options: [
							{ name: 'Can Comment', value: 'comment' },
							{ name: 'Can Edit', value: 'edit' },
							{ name: 'Can View', value: 'view' },
							{ name: 'No Access', value: 'private' },
						],
					},
					{
						displayName: 'Invite Link Role',
						name: 'inviteToAccountAndBoardLinkAccess',
						type: 'options',
						default: 'no_access',
						description:
							'Role given to people who join through the invite-to-team-and-board link. Miro always uses Link Disabled for Enterprise plans.',
						options: [
							{ name: 'Commenter', value: 'commenter' },
							{ name: 'Editor', value: 'editor' },
							{ name: 'Link Disabled', value: 'no_access' },
							{ name: 'Viewer', value: 'viewer' },
						],
					},
					{
						displayName: 'Organization Members',
						name: 'organizationAccess',
						type: 'options',
						default: 'private',
						description: 'What members of your Miro organization can do',
						options: [
							{ name: 'Can Comment', value: 'comment' },
							{ name: 'Can Edit', value: 'edit' },
							{ name: 'Can View', value: 'view' },
							{ name: 'No Access', value: 'private' },
						],
					},
					{
						displayName: 'Team Members',
						name: 'teamAccess',
						type: 'options',
						default: 'private',
						description: 'What members of the destination team can do',
						options: [
							{ name: 'Can Comment', value: 'comment' },
							{ name: 'Can Edit', value: 'edit' },
							{ name: 'Can View', value: 'view' },
							{ name: 'No Access', value: 'private' },
						],
					},
					{
						displayName: 'Who Can Change Sharing',
						name: 'sharingAccess',
						type: 'options',
						default: 'team_members_with_editing_rights',
						description:
							'Who can change access and invite people. Miro may require contacting Miro Support before this can be changed.',
						options: [
							{ name: 'Owner and Co-Owners Only', value: 'owner_and_coowners' },
							{
								name: 'Team Members With Editing Rights',
								value: 'team_members_with_editing_rights',
							},
						],
					},
					{
						displayName: 'Who Can Copy and Export',
						name: 'copyAccess',
						type: 'options',
						default: 'anyone',
						description:
							'Who can copy the board or its objects, download images, and save it as a template or PDF',
						options: [
							{ name: 'Anyone', value: 'anyone' },
							{ name: 'Board Owner Only', value: 'board_owner' },
							{ name: 'Team Editors', value: 'team_editors' },
							{ name: 'Team Members', value: 'team_members' },
						],
					},
					{
						displayName: 'Who Can Start Collaboration Tools',
						name: 'collaborationToolsStartAccess',
						type: 'options',
						default: 'all_editors',
						description:
							'Who can start the timer, voting, video chat, screen sharing, and attention management. Miro may require contacting Miro Support before this can be changed.',
						options: [
							{ name: 'All Editors', value: 'all_editors' },
							{ name: 'Owner and Co-Owners Only', value: 'board_owners_and_coowners' },
						],
					},
				],
			},
		],
	};

	methods = {
		resourceMapping: {
			// Runs in the editor: reads the source board and turns each frame title into a mapping field.
			// It only reads the board; it never copies or changes anything.
			async getFrameFields(this: ILoadOptionsFunctions): Promise<ResourceMapperFields> {
				const boardId = extractBoardId(this.getCurrentNodeParameter('sourceBoard') as string);
				if (!boardId) {
					return {
						fields: [],
						emptyFieldsNotice: 'Paste a Source Board link above to load its frames.',
					};
				}

				// Problems are returned as a message shown in place of the fields, not thrown.
				// Throwing here makes n8n hide the whole Frame Content section without saying why.
				let frames: Frame[];
				try {
					frames = await getAllFrames.call(this, boardId);
				} catch {
					return {
						fields: [],
						emptyFieldsNotice:
							"Can't open this board. Check the Source Board link and that your Miro account has access to it.",
					};
				}

				const problems = findTitleProblems(frames);
				if (problems.length > 0) {
					return {
						fields: [],
						emptyFieldsNotice: `${problems.join(' ')} Give every frame a unique, non-empty title in Miro, then refresh the field list.`,
					};
				}

				return {
					fields: frames.map((frame) => ({
						id: frame.title, // The title is the key. Never the source frame ID.
						displayName: frame.title,
						type: 'string',
						required: true, // Every frame must get content; n8n shows a red triangle while one is missing.
						defaultMatch: false,
						canBeUsedToMatch: false,
						display: true,
					})),
				};
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
			try {
				// ---------- 1. Read this item's settings ----------
				const sourceBoardId = extractBoardId(
					this.getNodeParameter('sourceBoard', itemIndex) as string,
				);
				if (!sourceBoardId) {
					throw new NodeOperationError(this.getNode(), 'Source Board is empty', { itemIndex });
				}

				const mapping = this.getNodeParameter('frameContent', itemIndex) as ResourceMapperValue;
				const mappedContent: Record<string, string> = {};
				for (const [title, value] of Object.entries(mapping.value ?? {})) {
					if (value !== null && value !== undefined && String(value).trim() !== '') {
						mappedContent[title] = String(value);
					}
				}

				// Every frame field must have content for this item. Expressions can resolve to empty
				// (e.g. a blank cell), so this is checked per item, before anything is created.
				const emptyFrames = Object.entries(mapping.value ?? {})
					.filter(
						([, value]) => value === null || value === undefined || String(value).trim() === '',
					)
					.map(([title]) => `"${title}"`);
				if (emptyFrames.length > 0 || Object.keys(mappedContent).length === 0) {
					throw new NodeOperationError(
						this.getNode(),
						emptyFrames.length > 0
							? `Nothing was copied: no content for frame ${emptyFrames.join(', ')}.`
							: 'Nothing was copied: no frame content was provided.',
						{
							itemIndex,
							description:
								'Fill every frame field. If a field uses an expression, check that the input item has a value for it.',
						},
					);
				}

				// ---------- 2. Preflight: check the source board BEFORE creating anything ----------
				await miroRequest.call(this, 'GET', `/boards/${encodeURIComponent(sourceBoardId)}`);
				const sourceFrames = await getAllFrames.call(this, sourceBoardId);
				const problems = findTitleProblems(sourceFrames);
				const sourceTitles = new Set(sourceFrames.map((frame) => frame.title));
				for (const title of Object.keys(mappedContent)) {
					if (!sourceTitles.has(title)) {
						problems.push(`Mapped frame "${title}" no longer exists on the source board.`);
					}
				}
				if (problems.length > 0) {
					throw new NodeOperationError(
						this.getNode(),
						`Source board isn't ready, so nothing was copied: ${problems.join(' ')}`,
						{
							itemIndex,
							description:
								'Fix the frame titles on the source board, then reload the Frame Content fields.',
						},
					);
				}

				const teamId = (this.getNodeParameter('teamId', itemIndex) as string).trim();
				if (!teamId) {
					throw new NodeOperationError(this.getNode(), 'Destination Team ID is empty', {
						itemIndex,
						description: 'Enter the ID of the Miro team where the new board should be created.',
					});
				}

				const requestedName = (this.getNodeParameter('boardName', itemIndex) as string).trim();
				if (!requestedName) {
					throw new NodeOperationError(this.getNode(), 'New Board Name is empty', {
						itemIndex,
						description:
							'Enter a name for the new board. If it uses an expression, check that the input item has a value for it.',
					});
				}
				const boardName = requestedName.slice(0, 60);

				// Sharing Options only holds the settings the user added; anything missing follows Miro's defaults.
				const sharingChoices = this.getNodeParameter(
					'sharingOptions',
					itemIndex,
					{},
				) as IDataObject;

				const policy = buildPolicy(sharingChoices);

				// Text appearance. Without a Font Size option, the size is worked out per frame further down.
				const textOptions = this.getNodeParameter('textOptions', itemIndex, {}) as {
					fontFamily?: string;
					fontSize?: number;
					textAlign?: string;
				};
				const fixedFontSize = textOptions.fontSize;
				const textStyle: IDataObject = {
					fontFamily: textOptions.fontFamily ?? 'open_sans',
					textAlign: textOptions.textAlign ?? 'left',
				};

				// ---------- 3. Copy the board ----------
				const copyBody: IDataObject = { name: boardName, teamId };
				if (policy) copyBody.policy = policy;
				let newBoard: IDataObject;
				try {
					newBoard = await miroRequest.call(
						this,
						'PUT',
						'/boards',
						{ copy_from: sourceBoardId },
						copyBody,
					);
				} catch (copyError) {
					// If sharing settings were sent, they are the most likely reason Miro refused the copy
					// (plan or organization rules). Say so, instead of n8n's generic "check your credentials".
					throw new NodeApiError(
						this.getNode(),
						copyError as JsonObject,
						policy
							? {
									itemIndex,
									message:
										'Miro refused to create the board with these sharing settings, so nothing was created',
									description:
										'Your Miro plan or organization settings may not allow one of the chosen options. Change or remove the Sharing Options, then try again.',
								}
							: { itemIndex },
					);
				}
				const newBoardId = newBoard.id as string;
				const newBoardUrl = newBoard.viewLink as string;

				// ---------- 4. Fill the copy. From here on, a board exists, so errors must report it. ----------
				const populated: PopulatedFrame[] = [];
				try {
					// Find the copied frames by title. Retry briefly in case the copy is still settling.
					const wantedTitles = Object.keys(mappedContent);
					let lookup = new Map<string, Frame[]>();
					for (let attempt = 1; attempt <= 3; attempt++) {
						lookup = framesByTitle(await getAllFrames.call(this, newBoardId));
						if (wantedTitles.every((title) => lookup.has(title))) break;
						if (attempt < 3) await sleep(2000);
					}

					for (const [title, content] of Object.entries(mappedContent)) {
						const matches = lookup.get(title) ?? [];
						if (matches.length !== 1) {
							throw new NodeOperationError(
								this.getNode(),
								matches.length === 0
									? `No frame titled "${title}" on the copied board.`
									: `${matches.length} frames titled "${title}" on the copied board.`,
							);
						}
						const frame = matches[0];

						// Center the text in the frame. Child positions are relative to the frame's top-left corner.
						const text = await miroRequest.call(
							this,
							'POST',
							`/boards/${encodeURIComponent(newBoardId)}/texts`,
							{},
							{
								data: { content },
								style: {
									...textStyle,
									// Miro expects the font size as a string.
									fontSize: String(fixedFontSize ?? fitFontSize(content, frame)),
								},
								parent: { id: frame.id },
								position: { x: frame.width / 2, y: frame.height / 2 },
								geometry: { width: Math.round(frame.width * 0.8) },
							},
						);
						populated.push({ title, frameId: frame.id, textId: text.id as string });
					}
				} catch (fillError) {
					const done = populated.map((p) => p.title).join(', ') || 'none';
					throw new NodeOperationError(
						this.getNode(),
						`Board was copied, but filling it failed: ${(fillError as Error).message}`,
						{
							itemIndex,
							description: `The new board was kept so you can inspect it: ${newBoardUrl} (ID ${newBoardId}). Frames already filled: ${done}.`,
						},
					);
				}

				// ---------- 5. Output one result per input item ----------
				returnData.push({
					json: {
						boardId: newBoardId,
						boardUrl: newBoardUrl,
						boardName,
						teamId,
						sourceBoardId,
						appliedPolicy: policy ?? 'Miro defaults',
						populatedFrames: populated,
					},
					pairedItem: { item: itemIndex },
				});
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({
						json: { error: (error as Error).message },
						pairedItem: { item: itemIndex },
					});
					continue;
				}
				// Our own errors pass through unchanged (n8n returns the same error when wrapping one).
				if (error instanceof NodeOperationError) {
					throw new NodeOperationError(this.getNode(), error, { itemIndex });
				}
				// Anything not already a NodeOperationError came from the Miro API call itself.
				throw new NodeApiError(this.getNode(), error as JsonObject, { itemIndex });
			}
		}

		return [returnData];
	}
}
