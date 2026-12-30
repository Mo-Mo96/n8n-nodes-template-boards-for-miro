// A stand-in for the Miro REST API, used by the tests instead of the real one.
// It follows Miro's documented rules for the endpoints this node uses, so a request the real API
// would refuse (for example an unknown policy value) is refused here too.

export interface RecordedRequest {
	credentialType: string;
	method: string;
	path: string;
	qs: Record<string, unknown>;
	body?: Record<string, any>;
}

export interface FrameSpec {
	title: string;
	width?: number;
	height?: number;
}

interface FakeFrame {
	id: string;
	title: string;
	width: number;
	height: number;
}

interface FakeBoard {
	id: string;
	name: string;
	teamId: string;
	frames: FakeFrame[];
	texts: Array<Record<string, any>>;
	policy?: Record<string, any>;
}

export interface Failure {
	// Which requests to fail: matched against "METHOD /path" (e.g. "PUT /boards").
	when: (request: RecordedRequest) => boolean;
	status: number;
	message?: string;
	// How many matching requests fail before the rule stops applying. Default: every one.
	times?: number;
}

export interface FakeMiroOptions {
	sourceBoardId?: string;
	sourceFrames?: FrameSpec[];
	sourceTeamId?: string;
	failures?: Failure[];
	// Items per page when listing frames, to exercise paging.
	pageSize?: number;
	// How many times listing frames on a NEW board returns nothing before the frames "appear".
	copySettlesAfter?: number;
}

// Values Miro documents as allowed in a copy-board request (developers.miro.com, "Copy board").
export const MIRO_ALLOWED = {
	access: ['private', 'view', 'edit', 'comment'],
	teamAccess: ['private', 'view', 'comment', 'edit'],
	organizationAccess: ['private', 'view', 'comment', 'edit'],
	inviteToAccountAndBoardLinkAccess: ['viewer', 'commenter', 'editor', 'no_access'],
	collaborationToolsStartAccess: ['all_editors', 'board_owners_and_coowners'],
	copyAccess: ['anyone', 'team_members', 'team_editors', 'board_owner'],
	sharingAccess: ['team_members_with_editing_rights', 'owner_and_coowners'],
} as const;

// What Miro documents as the default of each setting. An option the user adds starts on this value.
// (teamAccess has no single default: "edit" on the free plan and "private" on the others.)
export const MIRO_DEFAULTS = {
	access: 'private',
	teamAccess: 'private',
	organizationAccess: 'private',
	inviteToAccountAndBoardLinkAccess: 'no_access',
	collaborationToolsStartAccess: 'all_editors',
	copyAccess: 'anyone',
	sharingAccess: 'team_members_with_editing_rights',
} as const;

const SHARING_KEYS = ['access', 'teamAccess', 'organizationAccess', 'inviteToAccountAndBoardLinkAccess'];
const PERMISSION_KEYS = ['collaborationToolsStartAccess', 'copyAccess', 'sharingAccess'];

export function miroError(status: number, message?: string): Error {
	const text = message ?? `Miro responded with ${status}`;
	return Object.assign(new Error(text), {
		httpCode: String(status),
		statusCode: status,
		description: text,
	});
}

export class FakeMiro {
	readonly requests: RecordedRequest[] = [];
	readonly boards = new Map<string, FakeBoard>();
	readonly sourceBoardId: string;
	private counter = 0;
	private readonly failureCounts = new Map<Failure, number>();
	private readonly newBoardListCalls = new Map<string, number>();

	constructor(private readonly options: FakeMiroOptions = {}) {
		this.sourceBoardId = options.sourceBoardId ?? 'uSOURCE1=';
		const frames = (options.sourceFrames ?? [{ title: 'Summary' }, { title: 'Next Steps' }]).map(
			(spec, index) => ({
				id: `src-frame-${index}`,
				title: spec.title,
				width: spec.width ?? 800,
				height: spec.height ?? 600,
			}),
		);
		this.boards.set(this.sourceBoardId, {
			id: this.sourceBoardId,
			name: 'Template',
			teamId: options.sourceTeamId ?? 'team-source',
			frames,
			texts: [],
		});
	}

	get copiedBoards(): FakeBoard[] {
		return [...this.boards.values()].filter((board) => board.id !== this.sourceBoardId);
	}

	requestsFor(method: string, path: RegExp | string): RecordedRequest[] {
		return this.requests.filter(
			(r) => r.method === method && (typeof path === 'string' ? r.path === path : path.test(r.path)),
		);
	}

	// Plugged in as this.helpers.httpRequestWithAuthentication.
	async request(
		credentialType: string,
		options: { method: string; url: string; qs?: Record<string, unknown>; body?: Record<string, any> },
	): Promise<Record<string, any>> {
		const path = options.url.replace('https://api.miro.com/v2', '');
		const recorded: RecordedRequest = {
			credentialType,
			method: options.method,
			path,
			qs: options.qs ?? {},
			body: options.body,
		};
		this.requests.push(recorded);

		for (const failure of this.options.failures ?? []) {
			if (!failure.when(recorded)) continue;
			const used = this.failureCounts.get(failure) ?? 0;
			if (failure.times !== undefined && used >= failure.times) continue;
			this.failureCounts.set(failure, used + 1);
			throw miroError(failure.status, failure.message);
		}

		return this.route(recorded);
	}

	private route(request: RecordedRequest): Record<string, any> {
		const { method, path } = request;

		if (method === 'PUT' && path === '/boards') return this.copyBoard(request);

		const items = path.match(/^\/boards\/([^/]+)\/items$/);
		if (method === 'GET' && items) return this.listFrames(decodeURIComponent(items[1]), request);

		const texts = path.match(/^\/boards\/([^/]+)\/texts$/);
		if (method === 'POST' && texts) return this.createText(decodeURIComponent(texts[1]), request);

		const board = path.match(/^\/boards\/([^/]+)$/);
		if (method === 'GET' && board) {
			const found = this.boards.get(decodeURIComponent(board[1]));
			if (!found) throw miroError(404, 'Board not found');
			return { id: found.id, name: found.name, team: { id: found.teamId } };
		}
		if (method === 'DELETE' && board) {
			this.boards.delete(decodeURIComponent(board[1]));
			return {};
		}

		throw new Error(`FakeMiro has no route for ${method} ${path}`);
	}

	private copyBoard(request: RecordedRequest): Record<string, any> {
		const source = this.boards.get(String(request.qs.copy_from));
		if (!source) throw miroError(404, 'Source board not found');
		const body = request.body ?? {};

		if (typeof body.name !== 'string' || body.name.length < 1 || body.name.length > 60) {
			throw miroError(400, 'name must be 1 to 60 characters');
		}
		if (typeof body.teamId !== 'string' || body.teamId === '') {
			throw miroError(400, 'teamId is required');
		}
		this.validatePolicy(body.policy);

		this.counter += 1;
		const id = `uNEW${this.counter}=`;
		const board: FakeBoard = {
			id,
			name: body.name,
			teamId: body.teamId,
			frames: source.frames.map((frame, index) => ({ ...frame, id: `${id}-frame-${index}` })),
			texts: [],
			policy: body.policy,
		};
		this.boards.set(id, board);
		return { id, name: board.name, viewLink: `https://miro.com/app/board/${id}/`, team: { id: board.teamId } };
	}

	private validatePolicy(policy: Record<string, any> | undefined): void {
		if (policy === undefined) return;
		const allowedGroups: Record<string, string[]> = {
			sharingPolicy: SHARING_KEYS,
			permissionsPolicy: PERMISSION_KEYS,
		};
		for (const [group, value] of Object.entries(policy)) {
			if (!allowedGroups[group]) throw miroError(400, `Unknown policy group "${group}"`);
			if (Object.keys(value).length === 0) throw miroError(400, `Empty "${group}"`);
			for (const [key, setting] of Object.entries(value as Record<string, string>)) {
				if (!allowedGroups[group].includes(key)) throw miroError(400, `Unknown ${group} setting "${key}"`);
				const allowed = MIRO_ALLOWED[key as keyof typeof MIRO_ALLOWED] as readonly string[];
				if (!allowed.includes(setting)) {
					throw miroError(400, `"${setting}" is not allowed for ${key}`);
				}
			}
		}
	}

	private listFrames(boardId: string, request: RecordedRequest): Record<string, any> {
		const board = this.boards.get(boardId);
		if (!board) throw miroError(404, 'Board not found');
		if (request.qs.type !== 'frame') throw new Error('The node should only list frames');

		const isCopy = boardId !== this.sourceBoardId;
		if (isCopy && !request.qs.cursor) {
			const calls = (this.newBoardListCalls.get(boardId) ?? 0) + 1;
			this.newBoardListCalls.set(boardId, calls);
			if (calls <= (this.options.copySettlesAfter ?? 0)) return { data: [] };
		}

		const pageSize = this.options.pageSize ?? 50;
		const offset = Number(request.qs.cursor ?? 0);
		const page = board.frames.slice(offset, offset + pageSize);
		const next = offset + pageSize < board.frames.length ? String(offset + pageSize) : undefined;
		return {
			data: page.map((frame) => ({
				id: frame.id,
				type: 'frame',
				data: { title: frame.title },
				geometry: { width: frame.width, height: frame.height },
			})),
			...(next ? { cursor: next } : {}),
		};
	}

	private createText(boardId: string, request: RecordedRequest): Record<string, any> {
		const board = this.boards.get(boardId);
		if (!board) throw miroError(404, 'Board not found');
		const body = request.body ?? {};
		const parent = body.parent?.id;
		if (!board.frames.some((frame) => frame.id === parent)) throw miroError(400, 'Unknown parent frame');
		if (typeof body.data?.content !== 'string' || body.data.content === '') {
			throw miroError(400, 'content is required');
		}
		// Miro expects the font size as a string of digits.
		if (typeof body.style?.fontSize !== 'string' || !/^\d+$/.test(body.style.fontSize)) {
			throw miroError(400, 'fontSize must be a string of digits');
		}
		this.counter += 1;
		const text = { id: `text-${this.counter}`, ...body };
		board.texts.push(text);
		return { id: text.id };
	}
}
