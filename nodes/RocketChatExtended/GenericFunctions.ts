import type {
	ILoadOptionsFunctions,
	IExecuteFunctions,
	IDataObject,
	IHttpRequestMethods,
	IHttpRequestOptions,
	INodePropertyOptions
} from 'n8n-workflow';
import {
	NodeApiError,
} from 'n8n-workflow';

// ─── Error code mapping for enriched error messages ───
const RC_ERROR_MAP: Record<string, string> = {
	'error-not-allowed': 'Permission denied — you do not have the required role for this action.',
	'error-invalid-room': 'Invalid room — the room ID does not exist or you do not have access.',
	'error-action-not-allowed': 'Action not allowed — this operation is restricted by server policy.',
	'error-room-not-found': 'Room not found — verify the room ID or name.',
	'error-user-not-found': 'User not found — verify the user ID or username.',
	'error-invalid-message': 'Invalid message — the message ID does not exist.',
	'error-message-deleting-blocked': 'Message deletion is blocked by server configuration.',
	'error-pinning-message': 'Pinning failed — pinning may be disabled for this channel.',
	'error-not-authorized': 'Not authorized — your auth token may be expired or invalid.',
	'totp-required': 'Two-factor authentication is required for this action.',
};

/**
 * Enrich a Rocket.Chat error with a human-readable description.
 */
function enrichErrorMessage(errorBody: IDataObject): string {
	const errorType = (errorBody.errorType || errorBody.error) as string;
	if (errorType && RC_ERROR_MAP[errorType]) {
		return `${RC_ERROR_MAP[errorType]} (RC code: ${errorType})`;
	}
	return (errorBody.message || errorBody.error || 'Rocket.Chat API request failed') as string;
}

type ThrownHttpError = {
	message?: string;
	description?: string;
	httpCode?: string | null;
	statusCode?: number;
	body?: unknown;
	response?: { status?: number; data?: unknown };
	context?: { data?: unknown };
	cause?: { response?: { status?: number; data?: unknown } };
};

function asObject(value: unknown): IDataObject | undefined {
	return value && typeof value === 'object' && !Array.isArray(value) ? (value as IDataObject) : undefined;
}

/**
 * Pull the HTTP status and the Rocket.Chat response body out of whatever an n8n
 * HTTP helper threw:
 *  - httpRequestWithAuthentication wraps the axios error in a NodeApiError:
 *    status in `httpCode` (string), body in `context.data` (`cause` is not kept).
 *  - httpRequest rethrows the raw axios error: `response.status` / `response.data`.
 *  - legacy / request-style errors: `statusCode` / `body`.
 */
function extractHttpErrorDetails(error: unknown): { status?: number; body: IDataObject } {
	const err = (error ?? {}) as ThrownHttpError;

	const rawStatus = err.httpCode ?? err.statusCode ?? err.response?.status ?? err.cause?.response?.status;
	const parsedStatus = Number(rawStatus);
	const status = Number.isInteger(parsedStatus) && parsedStatus > 0 ? parsedStatus : undefined;

	const body =
		asObject(err.body) ??
		asObject(err.response?.data) ??
		asObject(err.context?.data) ??
		asObject(err.cause?.response?.data) ??
		{};

	return { status, body };
}

/**
 * Validate emoji format (:name:).
 */
export function validateEmoji(emoji: string): string {
	const trimmed = emoji.trim();
	if (!trimmed.startsWith(':') || !trimmed.endsWith(':')) {
		return `:${trimmed.replace(/^:/, '').replace(/:$/, '')}:`;
	}
	return trimmed;
}

/**
 * Validate ISO date string.
 */
export function validateISODate(dateStr: string, fieldName: string): void {
	const parsed = Date.parse(dateStr);
	if (isNaN(parsed)) {
		throw new Error(`Invalid date format for "${fieldName}". Expected ISO 8601 (e.g. 2026-01-01T00:00:00.000Z), got: "${dateStr}"`);
	}
}

/**
 * Make an authenticated API request to Rocket.Chat REST API v1.
 */
export async function rocketchatApiRequest(
	this: IExecuteFunctions | ILoadOptionsFunctions,
	method: IHttpRequestMethods,
	endpoint: string,
	body: IDataObject = {},
	qs: IDataObject = {},
): Promise<IDataObject> {
	const credentials = await this.getCredentials('rocketChatExtendedApi');
	const serverUrl = (credentials.serverUrl as string).replace(/\/$/, '');

	const options: IHttpRequestOptions = {
		method,
		url: `${serverUrl}/api/v1/${endpoint}`,
		headers: {
			'Content-Type': 'application/json',
		},
		body,
		qs,
		json: true,
	};

	if (method === 'GET') {
		delete options.body;
	}

	try {
		const response = await this.helpers.httpRequestWithAuthentication.call(
			this,
			'rocketChatExtendedApi',
			options,
		);
		return response as IDataObject;
	} catch (error) {
		const { status, body: errorBody } = extractHttpErrorDetails(error);
		const enriched = enrichErrorMessage(errorBody);
		// Prefer RC's own text as the description; n8n's wrapper only carries "Request failed with status code N".
		const rcText = [errorBody.error, errorBody.message].find((v): v is string => typeof v === 'string' && v !== '');
		const description = rcText ?? (error as ThrownHttpError).description ?? enriched;

		// message/description/httpCode must go in the options argument: in the first argument,
		// NodeApiError replaces the message with a generic text for known HTTP codes (403, 404…).
		throw new NodeApiError(
			this.getNode(),
			{ message: enriched, status: status ?? 0 },
			{ message: enriched, description, httpCode: status !== undefined ? String(status) : undefined },
		);
	}
}

/**
 * Make an authenticated API request and return all items (handles pagination).
 */
export async function rocketchatApiRequestAllItems(
	this: IExecuteFunctions | ILoadOptionsFunctions,
	propertyName: string,
	method: IHttpRequestMethods,
	endpoint: string,
	body: IDataObject = {},
	qs: IDataObject = {},
	limit = 0,
): Promise<IDataObject[]> {
	const returnData: IDataObject[] = [];
	const pageSize = 100;
	let offset = 0;

	qs.count = pageSize;

	do {
		qs.offset = offset;
		const responseData = await rocketchatApiRequest.call(this, method, endpoint, body, qs);

		const items = responseData[propertyName] as IDataObject[];
		if (!items || !Array.isArray(items)) {
			break;
		}

		returnData.push(...items);
		offset += pageSize;

		const total = responseData.total as number;
		if (offset >= total) {
			break;
		}

		if (limit > 0 && returnData.length >= limit) {
			return returnData.slice(0, limit);
		}
		// eslint-disable-next-line no-constant-condition
	} while (true);

	if (limit > 0 && returnData.length > limit) {
		return returnData.slice(0, limit);
	}

	return returnData;
}

/**
 * Resolve the correct API endpoint prefix based on channel type.
 */
export function getChannelEndpoint(channelType: string): string {
	return channelType === 'group' ? 'groups' : 'channels';
}

interface HttpRequestError {
	message?: string;
	statusCode?: number;
	httpCode?: string;
	response?: { status?: number; data?: unknown };
	body?: unknown;
}

/**
 * Read the HTTP status of an error thrown by n8n's `httpRequest` helper.
 * Errors from that helper are axios errors (`response.status`); other helpers use `statusCode`.
 */
function getHttpStatus(error: HttpRequestError): number {
	return error.response?.status ?? error.statusCode ?? (Number(error.httpCode) || 0);
}

/**
 * Build a NodeApiError for a failed multipart upload, keeping the Rocket.Chat error details.
 */
function uploadError(
	this: IExecuteFunctions,
	error: HttpRequestError,
	description?: string,
): NodeApiError {
	const status = getHttpStatus(error);
	let errorBody = error.response?.data ?? error.body;
	if (typeof errorBody === 'string') {
		try {
			errorBody = JSON.parse(errorBody);
		} catch {
			errorBody = undefined;
		}
	}
	const rcError =
		errorBody && typeof errorBody === 'object' ? enrichErrorMessage(errorBody as IDataObject) : '';
	const detail = rcError && rcError !== 'Rocket.Chat API request failed' ? ` — ${rcError}` : '';

	const message = `File upload failed: ${error.message || 'Unknown error'}${detail}`;
	// Message and description go in the options: otherwise NodeApiError replaces them
	// with a generic text for known HTTP status codes.
	return new NodeApiError(
		this.getNode(),
		{ message, status },
		{
			message,
			description: description ?? (rcError || undefined),
			httpCode: status ? String(status) : undefined,
		},
	);
}

/**
 * Upload a file to a Rocket.Chat room.
 *
 * Rocket.Chat 6.10+ uses a 2-step flow: rooms.media → rooms.mediaConfirm.
 * Older servers only have the legacy rooms.upload endpoint (removed in Rocket.Chat 8.0),
 * so a 404 on rooms.media triggers a fallback to rooms.upload.
 */
export async function rocketchatApiRequestUpload(
	this: IExecuteFunctions,
	roomId: string,
	fileBuffer: Buffer,
	fileName: string,
	description?: string,
	tmid?: string,
): Promise<IDataObject> {
	const credentials = await this.getCredentials('rocketChatExtendedApi');
	const serverUrl = (credentials.serverUrl as string).replace(/\/$/, '');
	const authHeaders = {
		'X-Auth-Token': credentials.authToken as string,
		'X-User-Id': credentials.userId as string,
	};

	const FormData = await import('form-data').then((m) => m.default || m);

	// A form-data body is a stream that is consumed when sent, so every request needs a fresh one.
	const postMultipart = async (endpoint: string, fields: IDataObject = {}): Promise<IDataObject> => {
		const formData = new FormData();
		formData.append('file', fileBuffer, { filename: fileName, contentType: 'application/octet-stream' });
		for (const [key, value] of Object.entries(fields)) {
			if (value !== undefined && value !== '') {
				formData.append(key, String(value));
			}
		}

		const raw = await this.helpers.httpRequest({
			method: 'POST',
			url: `${serverUrl}/api/v1/${endpoint}`,
			headers: {
				...formData.getHeaders(),
				...authHeaders,
			},
			body: formData,
		});
		return (typeof raw === 'string' ? JSON.parse(raw) : raw) as IDataObject;
	};

	// Step 1: Upload the file binary via multipart/form-data
	let uploadResponse: IDataObject;
	try {
		uploadResponse = await postMultipart(`rooms.media/${roomId}`);
	} catch (error) {
		const err = error as HttpRequestError;
		if (getHttpStatus(err) !== 404) {
			throw uploadError.call(this, err);
		}

		// rooms.media does not exist before Rocket.Chat 6.10: use the legacy single-step endpoint.
		try {
			return await postMultipart(`rooms.upload/${roomId}`, { description, tmid });
		} catch (legacyError) {
			const legacyErr = legacyError as HttpRequestError;
			const legacyStatus = getHttpStatus(legacyErr);
			throw uploadError.call(
				this,
				legacyErr,
				legacyStatus === 404
					? `Both rooms.media and rooms.upload returned 404 for room "${roomId}". ` +
						'Check that the Server URL in the credentials is the exact Rocket.Chat address ' +
						'(including https:// — a redirect, e.g. from http to https, turns the upload POST into a GET) ' +
						'and that the room ID is the room\'s internal ID, not its name.'
					: undefined,
			);
		}
	}

	const file = uploadResponse.file as IDataObject;
	if (!file || !file._id) {
		throw new NodeApiError(this.getNode(), {
			message: 'File upload succeeded but no file ID was returned.',
		});
	}

	// Step 2: Confirm the uploaded file with metadata
	const confirmBody: IDataObject = {};
	if (description) { confirmBody.description = description; }
	if (tmid) { confirmBody.tmid = tmid; }

	return rocketchatApiRequest.call(this, 'POST', `rooms.mediaConfirm/${roomId}/${file._id as string}`, confirmBody);
}

// ════════════════════════════════════════════
//  loadOptions methods (used by the node)
// ════════════════════════════════════════════

/**
 * Fetch all public channels for a dynamic dropdown.
 */
export async function getChannels(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	const data = await rocketchatApiRequestAllItems.call(this, 'channels', 'GET', 'channels.list');
	return data.map((ch) => ({
		name: (ch.name || ch._id) as string,
		value: ch._id as string,
	}));
}

/**
 * Fetch all joined channels for a dynamic dropdown.
 */
export async function getJoinedChannels(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	const data = await rocketchatApiRequestAllItems.call(this, 'channels', 'GET', 'channels.list.joined');
	return data.map((ch) => ({
		name: (ch.name || ch._id) as string,
		value: ch._id as string,
	}));
}

/**
 * Fetch all users for a dynamic dropdown.
 */
export async function getUsers(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	const data = await rocketchatApiRequestAllItems.call(this, 'users', 'GET', 'users.list');
	return data.map((u) => ({
		name: (`${u.username || ''} (${u.name || ''})` as string).trim(),
		value: u._id as string,
	}));
}
