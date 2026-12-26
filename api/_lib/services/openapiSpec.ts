import { ALL_API_SCOPES, ALL_WEBHOOK_EVENTS, VALID_BLOCK_KINDS } from './types.ts';

export function buildOpenApiSpec(origin: string) {
  const base = origin.replace(/\/+$/, '');
  const hostname = (() => {
    try {
      return new URL(base).hostname.toLowerCase();
    } catch {
      return 'iveo.site';
    }
  })();
  const isProdDomain = hostname === 'iveo.site' || hostname.endsWith('.iveo.site');
  const servers = isProdDomain
    ? [
        { url: 'https://api.iveo.site/v1', description: 'Production API v1 (api.iveo.site)' },
        { url: 'https://iveo.site/api/v1', description: 'Compatibility API v1' },
      ]
    : hostname.startsWith('api.')
      ? [
          { url: `${base}/v1`, description: 'Developer API v1' },
          { url: `${base}/api/v1`, description: 'Compatibility API v1' },
        ]
      : [{ url: `${base}/api/v1`, description: 'Developer API v1' }];
  return {
    openapi: '3.1.0',
    info: {
      title: 'Iveo Developer API',
      version: '1.0.0',
      description:
        'Manage your Iveo link-in-bio profile, blocks, appearance, revisions, snapshots, analytics, and webhooks programmatically. Free for every account.',
    },
    servers,
    security: [{ BearerAuth: [] }],
    components: {
      securitySchemes: {
        BearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description: 'Personal Access Token prefixed with `iveo_pat_`, created in Settings → AI assistants & API.',
        },
      },
      schemas: {
        Error: {
          type: 'object',
          properties: {
            error: { type: 'string' },
            message: { type: 'string' },
          },
          required: ['error', 'message'],
        },
        Block: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            kind: { type: 'string', enum: [...VALID_BLOCK_KINDS] },
            title: { type: 'string' },
            url: { type: ['string', 'null'] },
            position: { type: 'integer' },
            isActive: { type: 'boolean' },
            isArchived: { type: 'boolean' },
            layout: { type: 'string', enum: ['classic', 'featured'] },
          },
        },
      },
    },
    'x-iveo-scopes': [...ALL_API_SCOPES],
    'x-iveo-webhook-events': [...ALL_WEBHOOK_EVENTS],
    paths: {
      '/profile': {
        get: {
          summary: 'Get your profile',
          tags: ['Profile'],
          security: [{ BearerAuth: [] }],
          'x-required-scope': 'profile:read',
          responses: { '200': { description: 'Profile object' }, '401': { description: 'Unauthorized' } },
        },
        patch: {
          summary: 'Update your profile',
          tags: ['Profile'],
          'x-required-scope': 'profile:write',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    displayName: { type: 'string', maxLength: 120 },
                    bio: { type: 'string', maxLength: 500 },
                    whatsappNumber: { type: ['string', 'null'], description: 'E.164 format with country code, e.g. +14155550123' },
                    hideFooter: { type: 'boolean' },
                    hideFromSearch: { type: 'boolean' },
                    customSeoTitle: { type: ['string', 'null'] },
                    customSeoDescription: { type: ['string', 'null'] },
                    status: { type: 'string', enum: ['active', 'private', 'unpublished'] },
                  },
                },
              },
            },
          },
          responses: { '200': { description: 'Updated profile and revisionId' }, '400': { description: 'Validation error' } },
        },
      },
      '/blocks': {
        get: {
          summary: 'List page blocks',
          tags: ['Blocks'],
          'x-required-scope': 'blocks:read',
          parameters: [
            { name: 'includeArchived', in: 'query', schema: { type: 'boolean' } },
          ],
          responses: { '200': { description: 'Array of blocks' } },
        },
        post: {
          summary: 'Create a block',
          tags: ['Blocks'],
          'x-required-scope': 'blocks:write',
          requestBody: {
            required: true,
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Block' } } },
          },
          responses: { '201': { description: 'Created block and revisionId' } },
        },
      },
      '/blocks/reorder': {
        post: {
          summary: 'Reorder blocks (omitted blocks stay at the end)',
          tags: ['Blocks'],
          'x-required-scope': 'blocks:write',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['orderedIds'],
                  properties: { orderedIds: { type: 'array', items: { type: 'string' } } },
                },
              },
            },
          },
          responses: { '200': { description: 'Reordered blocks' } },
        },
      },
      '/blocks/{id}': {
        patch: {
          summary: 'Update a block',
          tags: ['Blocks'],
          'x-required-scope': 'blocks:write',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Updated block' }, '404': { description: 'Not found' } },
        },
        delete: {
          summary: 'Delete a block',
          tags: ['Blocks'],
          'x-required-scope': 'blocks:write',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Deleted confirmation' }, '404': { description: 'Not found' } },
        },
      },
      '/appearance': {
        get: {
          summary: 'Get appearance settings',
          tags: ['Appearance'],
          'x-required-scope': 'appearance:read',
          responses: { '200': { description: 'Appearance settings' } },
        },
        patch: {
          summary: 'Update appearance settings',
          tags: ['Appearance'],
          'x-required-scope': 'appearance:write',
          responses: { '200': { description: 'Updated appearance' } },
        },
      },
      '/analytics': {
        get: {
          summary: 'Read analytics summary',
          tags: ['Analytics'],
          'x-required-scope': 'analytics:read',
          parameters: [
            { name: 'from', in: 'query', schema: { type: 'string', format: 'date' } },
            { name: 'to', in: 'query', schema: { type: 'string', format: 'date' } },
          ],
          responses: { '200': { description: 'Analytics summary' } },
        },
      },
      '/revisions': {
        get: {
          summary: 'List page revision history',
          tags: ['Revisions'],
          'x-required-scope': 'revisions:read',
          responses: { '200': { description: 'Paginated revisions' } },
        },
      },
      '/revisions/{id}/restore': {
        post: {
          summary: 'Restore page to a previous revision',
          tags: ['Revisions'],
          'x-required-scope': 'revisions:write',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Restored snapshot & new revision' } },
        },
      },
      '/snapshots': {
        get: {
          summary: 'List named snapshots',
          tags: ['Snapshots'],
          'x-required-scope': 'snapshots:read',
          responses: { '200': { description: 'Paginated snapshots' } },
        },
        post: {
          summary: 'Create a named snapshot',
          tags: ['Snapshots'],
          'x-required-scope': 'snapshots:write',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['name'],
                  properties: { name: { type: 'string' }, description: { type: 'string' } },
                },
              },
            },
          },
          responses: { '201': { description: 'Created snapshot' } },
        },
      },
      '/snapshots/{id}': {
        delete: {
          summary: 'Delete a named snapshot',
          tags: ['Snapshots'],
          'x-required-scope': 'snapshots:write',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Deleted confirmation' } },
        },
      },
      '/snapshots/{id}/restore': {
        post: {
          summary: 'Restore page from a named snapshot',
          tags: ['Snapshots'],
          'x-required-scope': 'snapshots:write',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Restored snapshot' } },
        },
      },
      '/webhooks': {
        get: {
          summary: 'List configured webhooks',
          tags: ['Webhooks'],
          'x-required-scope': 'webhooks:manage',
          responses: { '200': { description: 'Webhook list (secrets omitted)' } },
        },
        post: {
          summary: 'Create an outbound webhook',
          tags: ['Webhooks'],
          'x-required-scope': 'webhooks:manage',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['url', 'events'],
                  properties: {
                    url: { type: 'string', format: 'uri' },
                    events: { type: 'array', items: { type: 'string', enum: [...ALL_WEBHOOK_EVENTS] } },
                  },
                },
              },
            },
          },
          responses: { '201': { description: 'Webhook created (signingSecret returned once)' } },
        },
      },
      '/webhooks/{id}': {
        delete: {
          summary: 'Delete a webhook',
          tags: ['Webhooks'],
          'x-required-scope': 'webhooks:manage',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Deleted confirmation' } },
        },
      },
      '/webhooks/{id}/test': {
        post: {
          summary: 'Send a test webhook event',
          tags: ['Webhooks'],
          'x-required-scope': 'webhooks:manage',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Delivery attempt record' } },
        },
      },
      '/webhooks/{id}/deliveries': {
        get: {
          summary: 'List recent deliveries for a webhook',
          tags: ['Webhooks'],
          'x-required-scope': 'webhooks:manage',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Delivery logs' } },
        },
      },
      '/audit': {
        get: {
          summary: 'List audit activity log',
          tags: ['Revisions'],
          'x-required-scope': 'revisions:read',
          responses: { '200': { description: 'Paginated audit log entries' } },
        },
      },
    },
  };
}
