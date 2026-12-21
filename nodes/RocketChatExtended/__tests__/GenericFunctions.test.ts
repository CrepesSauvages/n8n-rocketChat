import {
    validateEmoji,
    validateISODate,
    getChannelEndpoint,
} from '../GenericFunctions';

// ═══════════════════════════════════════════
//  validateEmoji
// ═══════════════════════════════════════════

describe('validateEmoji', () => {
    it('returns already formatted emoji unchanged', () => {
        expect(validateEmoji(':thumbsup:')).toBe(':thumbsup:');
    });

    it('wraps emoji name missing both colons', () => {
        expect(validateEmoji('rocket')).toBe(':rocket:');
    });

    it('wraps emoji missing trailing colon', () => {
        expect(validateEmoji(':rocket')).toBe(':rocket:');
    });

    it('wraps emoji missing leading colon', () => {
        expect(validateEmoji('rocket:')).toBe(':rocket:');
    });

    it('trims whitespace and wraps', () => {
        expect(validateEmoji('  fire  ')).toBe(':fire:');
    });

    it('handles already valid emoji with spaces', () => {
        expect(validateEmoji('  :smile:  ')).toBe(':smile:');
    });
});

// ═══════════════════════════════════════════
//  validateISODate
// ═══════════════════════════════════════════

describe('validateISODate', () => {
    it('accepts valid ISO 8601 date', () => {
        expect(() => validateISODate('2026-01-01T00:00:00.000Z', 'testField')).not.toThrow();
    });

    it('accepts valid short ISO date', () => {
        expect(() => validateISODate('2026-03-02', 'testField')).not.toThrow();
    });

    it('throws on invalid date string', () => {
        expect(() => validateISODate('not-a-date', 'Scheduled Date'))
            .toThrow('Invalid date format for "Scheduled Date"');
    });

    it('throws on empty string', () => {
        expect(() => validateISODate('', 'Latest')).toThrow('Invalid date format');
    });

    it('includes the field name in error message', () => {
        expect(() => validateISODate('abc', 'Oldest'))
            .toThrow('"Oldest"');
    });
});

// ═══════════════════════════════════════════
//  getChannelEndpoint
// ═══════════════════════════════════════════

describe('getChannelEndpoint', () => {
    it('returns "channels" for channel type', () => {
        expect(getChannelEndpoint('channel')).toBe('channels');
    });

    it('returns "groups" for group type', () => {
        expect(getChannelEndpoint('group')).toBe('groups');
    });

    it('returns "channels" for unknown type (fallback)', () => {
        expect(getChannelEndpoint('unknown')).toBe('channels');
    });
});

// ═══════════════════════════════════════════
//  rocketchatApiRequest (mocked)
// ═══════════════════════════════════════════

describe('rocketchatApiRequest', () => {
    // We need to test this with a mocked context
    const mockCredentials = {
        serverUrl: 'https://chat.example.com',
        userId: 'test-user-id',
        authToken: 'test-auth-token',
    };

    const createMockContext = (httpResponse: any, shouldThrow = false) => {
        const ctx = {
            getCredentials: jest.fn().mockResolvedValue(mockCredentials),
            getNode: jest.fn().mockReturnValue({ name: 'TestNode', type: 'test' }),
            helpers: {
                httpRequestWithAuthentication: jest.fn(),
            },
        };

        if (shouldThrow) {
            ctx.helpers.httpRequestWithAuthentication.mockRejectedValue(httpResponse);
        } else {
            ctx.helpers.httpRequestWithAuthentication.mockResolvedValue(httpResponse);
        }

        return ctx;
    };

    it('makes a GET request with correct URL and no body', async () => {
        const { rocketchatApiRequest } = require('../GenericFunctions');
        const mockCtx = createMockContext({ success: true, channels: [] });

        const result = await rocketchatApiRequest.call(mockCtx, 'GET', 'channels.list', {}, { count: 10 });

        expect(result).toEqual({ success: true, channels: [] });

        const callArgs = mockCtx.helpers.httpRequestWithAuthentication.mock.calls[0];
        expect(callArgs[0]).toBe('rocketChatExtendedApi');

        const options = callArgs[1];
        expect(options.method).toBe('GET');
        expect(options.url).toBe('https://chat.example.com/api/v1/channels.list');
        expect(options.body).toBeUndefined();
        expect(options.qs).toEqual({ count: 10 });
    });

    it('makes a POST request with body', async () => {
        const { rocketchatApiRequest } = require('../GenericFunctions');
        const mockCtx = createMockContext({ success: true });

        await rocketchatApiRequest.call(mockCtx, 'POST', 'channels.create', { name: 'test-channel' });

        const options = mockCtx.helpers.httpRequestWithAuthentication.mock.calls[0][1];
        expect(options.method).toBe('POST');
        expect(options.body).toEqual({ name: 'test-channel' });
    });

    it('strips trailing slash from server URL', async () => {
        const { rocketchatApiRequest } = require('../GenericFunctions');
        const mockCtx = createMockContext({ success: true });
        mockCtx.getCredentials.mockResolvedValue({ ...mockCredentials, serverUrl: 'https://chat.example.com/' });

        await rocketchatApiRequest.call(mockCtx, 'GET', 'me');

        const options = mockCtx.helpers.httpRequestWithAuthentication.mock.calls[0][1];
        expect(options.url).toBe('https://chat.example.com/api/v1/me');
    });

    it('throws NodeApiError on failure', async () => {
        const { rocketchatApiRequest } = require('../GenericFunctions');
        const mockCtx = createMockContext(
            { message: 'Unauthorized', statusCode: 401, body: { errorType: 'error-not-authorized' } },
            true,
        );

        await expect(rocketchatApiRequest.call(mockCtx, 'GET', 'me')).rejects.toThrow();
    });

    describe('error mapping for a 403 error-not-allowed', () => {
        const { NodeApiError } = require('n8n-workflow');
        const MAPPED = 'Permission denied — you do not have the required role for this action.';
        const RC_TEXT = 'User does not have the permissions required for this action [error-not-allowed]';
        const rcBody = { success: false, error: RC_TEXT, errorType: 'error-not-allowed' };

        // Mimics axios: n8n-core checks `constructor.name === 'AxiosError'`.
        class AxiosError extends Error {
            isAxiosError = true;
            constructor(public response: { status: number; data: unknown }) {
                super(`Request failed with status code ${response.status}`);
            }
        }

        const expectMapped = async (thrown: unknown) => {
            const { rocketchatApiRequest } = require('../GenericFunctions');
            const mockCtx = createMockContext(thrown, true);

            const error = await rocketchatApiRequest.call(mockCtx, 'GET', 'channels.info').catch((e: unknown) => e);

            expect(error).toBeInstanceOf(NodeApiError);
            expect(error.message).toContain(MAPPED);
            expect(error.message).toContain('(RC code: error-not-allowed)');
            expect(error.message).not.toContain('Forbidden - perhaps check your credentials?');
            expect(error.httpCode).toBe('403');
            expect(error.description).toBe(RC_TEXT);
        };

        it('handles the NodeApiError thrown by httpRequestWithAuthentication (status in httpCode, body in context.data)', async () => {
            // This is what n8n-core does: `throw new NodeApiError(this.getNode(), axiosError)`
            const wrapped = new NodeApiError({ name: 'TestNode', type: 'test' }, new AxiosError({ status: 403, data: rcBody }));
            await expectMapped(wrapped);
        });

        it('handles a raw axios error (status in response.status, body in response.data)', async () => {
            await expectMapped(new AxiosError({ status: 403, data: rcBody }));
        });

        it('handles a legacy error shape (statusCode + body)', async () => {
            await expectMapped({ message: 'Forbidden', statusCode: 403, body: rcBody });
        });
    });

    it('keeps the RC message for unmapped error types', async () => {
        const { rocketchatApiRequest } = require('../GenericFunctions');
        const mockCtx = createMockContext(
            { response: { status: 404, data: { success: false, error: 'Something custom' } } },
            true,
        );

        const error = await rocketchatApiRequest.call(mockCtx, 'GET', 'me').catch((e: unknown) => e);

        expect(error.message).toBe('Something custom');
        expect(error.httpCode).toBe('404');
    });
});

// ═══════════════════════════════════════════
//  rocketchatApiRequestAllItems (mocked)
// ═══════════════════════════════════════════

describe('rocketchatApiRequestAllItems', () => {
    const mockCredentials = {
        serverUrl: 'https://chat.example.com',
        userId: 'test-user-id',
        authToken: 'test-auth-token',
    };

    it('paginates and collects all items', async () => {
        const { rocketchatApiRequestAllItems } = require('../GenericFunctions');

        // pageSize is 100 internally, so total must exceed first batch to trigger page 2
        const page1 = { channels: Array.from({ length: 100 }, (_, i) => ({ _id: `${i}` })), total: 150 };
        const page2 = { channels: Array.from({ length: 50 }, (_, i) => ({ _id: `${100 + i}` })), total: 150 };

        const mockCtx = {
            getCredentials: jest.fn().mockResolvedValue(mockCredentials),
            getNode: jest.fn().mockReturnValue({ name: 'TestNode', type: 'test' }),
            helpers: {
                httpRequestWithAuthentication: jest.fn()
                    .mockResolvedValueOnce(page1)
                    .mockResolvedValueOnce(page2),
            },
        };

        const result = await rocketchatApiRequestAllItems.call(mockCtx, 'channels', 'GET', 'channels.list');
        expect(result).toHaveLength(150);
        expect(mockCtx.helpers.httpRequestWithAuthentication).toHaveBeenCalledTimes(2);
    });

    it('respects limit parameter', async () => {
        const { rocketchatApiRequestAllItems } = require('../GenericFunctions');

        const page1 = { channels: [{ _id: '1' }, { _id: '2' }, { _id: '3' }], total: 10 };

        const mockCtx = {
            getCredentials: jest.fn().mockResolvedValue(mockCredentials),
            getNode: jest.fn().mockReturnValue({ name: 'TestNode', type: 'test' }),
            helpers: {
                httpRequestWithAuthentication: jest.fn().mockResolvedValue(page1),
            },
        };

        const result = await rocketchatApiRequestAllItems.call(mockCtx, 'channels', 'GET', 'channels.list', {}, {}, 2);
        expect(result).toHaveLength(2);
    });

    it('stops when response has no items array', async () => {
        const { rocketchatApiRequestAllItems } = require('../GenericFunctions');

        const mockCtx = {
            getCredentials: jest.fn().mockResolvedValue(mockCredentials),
            getNode: jest.fn().mockReturnValue({ name: 'TestNode', type: 'test' }),
            helpers: {
                httpRequestWithAuthentication: jest.fn().mockResolvedValue({ success: true }),
            },
        };

        const result = await rocketchatApiRequestAllItems.call(mockCtx, 'channels', 'GET', 'channels.list');
        expect(result).toHaveLength(0);
    });
});

// ═══════════════════════════════════════════
//  rocketchatApiRequestUpload (mocked)
// ═══════════════════════════════════════════

describe('rocketchatApiRequestUpload', () => {
    const mockCredentials = {
        serverUrl: 'https://chat.example.com',
        userId: 'test-user-id',
        authToken: 'test-auth-token',
    };

    const createUploadContext = (httpResponse: any, shouldThrow = false) => {
        const ctx = {
            getCredentials: jest.fn().mockResolvedValue(mockCredentials),
            getNode: jest.fn().mockReturnValue({ name: 'TestNode', type: 'test' }),
            helpers: {
                httpRequest: jest.fn(),
                httpRequestWithAuthentication: jest.fn(), // Needed for rocketchatApiRequest mock
            },
        };

        if (shouldThrow) {
            ctx.helpers.httpRequest.mockRejectedValue(httpResponse);
        } else {
            ctx.helpers.httpRequest.mockResolvedValue(httpResponse);
        }

        return ctx;
    };

    it('uploads file and confirms via 2-step process', async () => {
        const { rocketchatApiRequestUpload, rocketchatApiRequest } = require('../GenericFunctions');
        const mockCtx = createUploadContext(JSON.stringify({ file: { _id: 'file123' } }));

        // Mock the internal call to rocketchatApiRequest for the confirm step
        mockCtx.helpers.httpRequestWithAuthentication.mockResolvedValue({ success: true, message: {} });

        const result = await rocketchatApiRequestUpload.call(
            mockCtx,
            'room123',
            Buffer.from('dummy'),
            'image.png',
            'A nice image',
            'thread123'
        );

        // Check Step 1: Binary Upload
        expect(mockCtx.helpers.httpRequest).toHaveBeenCalledTimes(1);
        const uploadOptions = mockCtx.helpers.httpRequest.mock.calls[0][0];
        expect(uploadOptions.method).toBe('POST');
        expect(uploadOptions.url).toBe('https://chat.example.com/api/v1/rooms.media/room123');
        expect(uploadOptions.headers['X-Auth-Token']).toBe('test-auth-token');
        expect(uploadOptions.headers['X-User-Id']).toBe('test-user-id');

        // Expect body to be a FormData object
        expect(uploadOptions.body).toBeDefined();
        expect(uploadOptions.body.append).toBeDefined();

        // Check Step 2: Confirm metadata
        expect(mockCtx.helpers.httpRequestWithAuthentication).toHaveBeenCalledTimes(1);
        const confirmOptionsArgs = mockCtx.helpers.httpRequestWithAuthentication.mock.calls[0];
        expect(confirmOptionsArgs[0]).toBe('rocketChatExtendedApi');
        expect(confirmOptionsArgs[1].method).toBe('POST');
        expect(confirmOptionsArgs[1].url).toBe('https://chat.example.com/api/v1/rooms.mediaConfirm/room123/file123');
        expect(confirmOptionsArgs[1].body).toEqual({
            description: 'A nice image',
            tmid: 'thread123',
        });

        expect(result).toEqual({ success: true, message: {} });
    });

    it('throws NodeApiError if upload fails', async () => {
        const { rocketchatApiRequestUpload } = require('../GenericFunctions');
        const mockCtx = createUploadContext({ message: 'Upload Failed', statusCode: 500 }, true);

        await expect(rocketchatApiRequestUpload.call(
            mockCtx, 'room123', Buffer.from('dummy'), 'image.png'
        )).rejects.toThrow();
    });

    it('throws NodeApiError if file ID is missing from response', async () => {
        const { rocketchatApiRequestUpload } = require('../GenericFunctions');
        const mockCtx = createUploadContext(JSON.stringify({ success: true }));

        await expect(rocketchatApiRequestUpload.call(
            mockCtx, 'room123', Buffer.from('dummy'), 'image.png'
        )).rejects.toThrow();
    });

    // Errors thrown by n8n's httpRequest helper are axios errors: the status lives in `response.status`.
    const axios404 = () => ({
        message: 'Request failed with status code 404',
        response: { status: 404, data: { success: false, error: 'Not Found' } },
    });

    it('falls back to legacy rooms.upload when rooms.media returns 404 (Rocket.Chat < 6.10)', async () => {
        const { rocketchatApiRequestUpload } = require('../GenericFunctions');
        const mockCtx = createUploadContext(null);
        const legacyResponse = { success: true, message: { _id: 'msg1', rid: 'room123' } };
        mockCtx.helpers.httpRequest
            .mockReset()
            .mockRejectedValueOnce(axios404())
            .mockResolvedValueOnce(JSON.stringify(legacyResponse));

        const result = await rocketchatApiRequestUpload.call(
            mockCtx, 'room123', Buffer.from('dummy'), 'image.png', 'A nice image', 'thread123',
        );

        expect(mockCtx.helpers.httpRequest).toHaveBeenCalledTimes(2);
        const firstCall = mockCtx.helpers.httpRequest.mock.calls[0][0];
        const legacyCall = mockCtx.helpers.httpRequest.mock.calls[1][0];
        expect(firstCall.url).toBe('https://chat.example.com/api/v1/rooms.media/room123');
        expect(legacyCall.method).toBe('POST');
        expect(legacyCall.url).toBe('https://chat.example.com/api/v1/rooms.upload/room123');
        expect(legacyCall.headers['X-Auth-Token']).toBe('test-auth-token');
        expect(legacyCall.headers['X-User-Id']).toBe('test-user-id');

        // A consumed form-data stream cannot be re-sent: the retry needs a fresh body.
        expect(legacyCall.body).not.toBe(firstCall.body);
        const legacyBody = legacyCall.body.getBuffer().toString();
        expect(legacyBody).toContain('name="file"; filename="image.png"');
        expect(legacyBody).toMatch(/name="description"\r\n\r\nA nice image/);
        expect(legacyBody).toMatch(/name="tmid"\r\n\r\nthread123/);

        // Legacy endpoint posts the message itself: no confirm step.
        expect(mockCtx.helpers.httpRequestWithAuthentication).not.toHaveBeenCalled();
        expect(result).toEqual(legacyResponse);
    });

    it('does not fall back to rooms.upload on non-404 errors', async () => {
        const { rocketchatApiRequestUpload } = require('../GenericFunctions');
        const mockCtx = createUploadContext({
            message: 'Request failed with status code 403',
            response: { status: 403, data: { success: false, error: 'error-not-allowed' } },
        }, true);

        await expect(rocketchatApiRequestUpload.call(
            mockCtx, 'room123', Buffer.from('dummy'), 'image.png',
        )).rejects.toMatchObject({ httpCode: '403' });
        expect(mockCtx.helpers.httpRequest).toHaveBeenCalledTimes(1);
    });

    it('reports a helpful error when both rooms.media and rooms.upload return 404', async () => {
        const { rocketchatApiRequestUpload } = require('../GenericFunctions');
        const mockCtx = createUploadContext(axios404(), true);

        const error = await rocketchatApiRequestUpload.call(
            mockCtx, 'room123', Buffer.from('dummy'), 'image.png',
        ).catch((e: Error) => e);

        expect(mockCtx.helpers.httpRequest).toHaveBeenCalledTimes(2);
        expect(error.message).toContain('404');
        expect(error.httpCode).toBe('404');
        expect(error.description).toContain('rooms.media');
        expect(error.description).toContain('rooms.upload');
        expect(error.description).toContain('Server URL');
    });
});
