import { dbGetAnalytics, dbGetContacts } from '../azureSql.ts';
import {
  generateOpaqueId,
  storeGetPendingActionById,
  storeInsertPendingAction,
  storeListPendingActionsByUser,
  storeUpdatePendingAction,
} from './platformStore.ts';
import { getProfileForActor, updateProfileForActor } from './profileService.ts';
import {
  createBlockForActor,
  deleteBlockForActor,
  listBlocksForActor,
  reorderBlocksForActor,
  updateBlockForActor,
} from './blocksService.ts';
import { getAppearanceForActor, updateAppearanceForActor } from './appearanceService.ts';
import {
  listRevisions,
  recordAuditEvent,
  restoreRevision,
} from './revisionsService.ts';
import {
  createNamedSnapshot,
  listNamedSnapshots,
  restoreNamedSnapshot,
} from './snapshotsService.ts';
import { dispatchWebhookEvent } from './webhooksService.ts';
import type {
  McpCapability,
  McpClientRecord,
  PendingActionRecord,
  PermissionLevel,
  ServiceActorContext,
  ServiceResult,
} from './types.ts';
import { VALID_BLOCK_KINDS } from './types.ts';

const PENDING_ACTION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

interface McpToolDef {
  name: string;
  description: string;
  capability: McpCapability;
  mode: 'read' | 'write';
  inputSchema: Record<string, unknown>;
}

export const MCP_TOOLS: readonly McpToolDef[] = [
  // Read tools
  {
    name: 'get_profile',
    description: 'Read the user\'s Iveo profile details (display name, bio, handle, SEO metadata, status).',
    capability: 'profile',
    mode: 'read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_blocks',
    description: 'List all blocks/links on the user\'s Iveo page in order.',
    capability: 'blocks',
    mode: 'read',
    inputSchema: {
      type: 'object',
      properties: { includeArchived: { type: 'boolean', description: 'Include archived blocks.' } },
      additionalProperties: false,
    },
  },
  {
    name: 'get_appearance',
    description: 'Read the user\'s current theme, background, typography, and button styling.',
    capability: 'appearance',
    mode: 'read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_analytics',
    description: 'Read page view and link click analytics for a date range (defaults to last 30 days).',
    capability: 'analytics',
    mode: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Start date YYYY-MM-DD' },
        to: { type: 'string', description: 'End date YYYY-MM-DD' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_contacts',
    description: 'List contact form submissions collected on the user\'s page.',
    capability: 'contacts',
    mode: 'read',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'integer', minimum: 1, maximum: 100 } },
      additionalProperties: false,
    },
  },
  {
    name: 'get_seo_status',
    description: 'Read SEO title, description, and search indexing visibility settings.',
    capability: 'seo',
    mode: 'read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_revisions',
    description: 'List recent page revisions and change summaries for undo/history.',
    capability: 'revisions',
    mode: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 50 },
        offset: { type: 'integer', minimum: 0 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_snapshots',
    description: 'List saved named checkpoints/snapshots of the page.',
    capability: 'snapshots',
    mode: 'read',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'integer', minimum: 1, maximum: 50 } },
      additionalProperties: false,
    },
  },
  // Write tools
  {
    name: 'update_profile',
    description: 'Update profile fields such as displayName, bio, customSeoTitle, customSeoDescription, whatsappNumber (E.164), or status.',
    capability: 'profile',
    mode: 'write',
    inputSchema: {
      type: 'object',
      properties: {
        displayName: { type: 'string', maxLength: 120 },
        bio: { type: 'string', maxLength: 500 },
        whatsappNumber: { type: ['string', 'null'] },
        hideFooter: { type: 'boolean' },
        hideFromSearch: { type: 'boolean' },
        customSeoTitle: { type: ['string', 'null'] },
        customSeoDescription: { type: ['string', 'null'] },
        status: { type: 'string', enum: ['active', 'private', 'unpublished'] },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'create_block',
    description: 'Create a new block/link on the user\'s Iveo page.',
    capability: 'blocks',
    mode: 'write',
    inputSchema: {
      type: 'object',
      required: ['kind', 'title'],
      properties: {
        kind: { type: 'string', enum: [...VALID_BLOCK_KINDS] },
        title: { type: 'string' },
        url: { type: ['string', 'null'] },
        position: { type: 'integer', minimum: 0 },
        layout: { type: 'string', enum: ['classic', 'featured'] },
        isActive: { type: 'boolean' },
      },
    },
  },
  {
    name: 'update_block',
    description: 'Update an existing block on the user\'s Iveo page by blockId.',
    capability: 'blocks',
    mode: 'write',
    inputSchema: {
      type: 'object',
      required: ['blockId'],
      properties: {
        blockId: { type: 'string' },
        title: { type: 'string' },
        url: { type: ['string', 'null'] },
        isActive: { type: 'boolean' },
        isArchived: { type: 'boolean' },
        layout: { type: 'string', enum: ['classic', 'featured'] },
      },
    },
  },
  {
    name: 'delete_block',
    description: 'Delete a block from the user\'s Iveo page by blockId.',
    capability: 'blocks',
    mode: 'write',
    inputSchema: {
      type: 'object',
      required: ['blockId'],
      properties: { blockId: { type: 'string' } },
      additionalProperties: false,
    },
  },
  {
    name: 'reorder_blocks',
    description: 'Reorder blocks using an array of block IDs. Omitted blocks remain at the end.',
    capability: 'blocks',
    mode: 'write',
    inputSchema: {
      type: 'object',
      required: ['orderedIds'],
      properties: { orderedIds: { type: 'array', items: { type: 'string' } } },
      additionalProperties: false,
    },
  },
  {
    name: 'update_appearance',
    description: 'Update visual appearance settings (vibeId, buttonShape, background, fontSettings, etc.).',
    capability: 'appearance',
    mode: 'write',
    inputSchema: {
      type: 'object',
      properties: {
        vibeId: { type: 'string' },
        buttonShape: { type: 'string' },
        background: { type: 'object' },
      },
    },
  },
  {
    name: 'restore_revision',
    description: 'Undo/restore the user\'s page back to a previous revision ID.',
    capability: 'revisions',
    mode: 'write',
    inputSchema: {
      type: 'object',
      required: ['revisionId'],
      properties: { revisionId: { type: 'string' } },
      additionalProperties: false,
    },
  },
  {
    name: 'create_snapshot',
    description: 'Create a named checkpoint/snapshot of the current page state.',
    capability: 'snapshots',
    mode: 'write',
    inputSchema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string', maxLength: 128 },
        description: { type: 'string', maxLength: 500 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'restore_snapshot',
    description: 'Restore the user\'s page to a named snapshot.',
    capability: 'snapshots',
    mode: 'write',
    inputSchema: {
      type: 'object',
      required: ['snapshotId'],
      properties: { snapshotId: { type: 'string' } },
      additionalProperties: false,
    },
  },
] as const;

const TOOLS_BY_NAME = new Map<string, McpToolDef>(MCP_TOOLS.map((t) => [t.name, t]));

export function isToolVisibleForPermissions(
  tool: McpToolDef,
  permissions: Record<McpCapability, PermissionLevel>
): boolean {
  const level = permissions[tool.capability] || 'off';
  if (level === 'off') return false;
  if (tool.mode === 'read') return true;
  return level === 'ask' || level === 'allow';
}

function summarizeWriteTool(toolName: string, args: Record<string, any>): string {
  switch (toolName) {
    case 'update_profile': {
      const keys = Object.keys(args || {});
      return keys.length ? `Update profile fields: ${keys.join(', ')}` : 'Update profile';
    }
    case 'create_block':
      return `Add ${args.kind || 'link'} block "${args.title || 'Untitled'}"`;
    case 'update_block':
      return `Update block ${args.blockId || ''}`.trim();
    case 'delete_block':
      return `Delete block ${args.blockId || ''}`.trim();
    case 'reorder_blocks':
      return `Reorder ${Array.isArray(args.orderedIds) ? args.orderedIds.length : 0} blocks`;
    case 'update_appearance':
      return `Update appearance (${Object.keys(args || {}).join(', ') || 'style'})`;
    case 'restore_revision':
      return `Restore revision ${args.revisionId || ''}`.trim();
    case 'create_snapshot':
      return `Create snapshot "${args.name || 'Checkpoint'}"`;
    case 'restore_snapshot':
      return `Restore snapshot ${args.snapshotId || ''}`.trim();
    default:
      return `Run ${toolName}`;
  }
}

async function executeMcpToolDirectly(
  actor: ServiceActorContext,
  username: string,
  toolName: string,
  args: Record<string, any>
): Promise<ServiceResult<any>> {
  switch (toolName) {
    case 'get_profile':
      return getProfileForActor(actor, username);
    case 'list_blocks':
      return listBlocksForActor(actor, username, { includeArchived: Boolean(args.includeArchived) });
    case 'get_appearance':
      return getAppearanceForActor(actor, username);
    case 'get_analytics': {
      const to = args.to ? new Date(String(args.to)) : new Date();
      const from = args.from ? new Date(String(args.from)) : new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000);
      const data = await dbGetAnalytics(username, from, to, true);
      return { ok: true, data: data || {} };
    }
    case 'list_contacts': {
      const all = await dbGetContacts(username);
      const limit = Math.min(100, Math.max(1, Number(args.limit) || 50));
      return { ok: true, data: all.slice(0, limit) };
    }
    case 'get_seo_status': {
      const prof = await getProfileForActor(actor, username);
      if (!prof.ok) return prof;
      return {
        ok: true,
        data: {
          username,
          customSeoTitle: prof.data.customSeoTitle || null,
          customSeoDescription: prof.data.customSeoDescription || null,
          hideFromSearch: Boolean(prof.data.hideFromSearch),
          status: prof.data.status || 'active',
        },
      };
    }
    case 'list_revisions':
      return listRevisions(actor, username, {
        limit: Number(args.limit) || 20,
        offset: Number(args.offset) || 0,
      });
    case 'list_snapshots':
      return listNamedSnapshots(actor, username, { limit: Number(args.limit) || 20 });
    case 'update_profile': {
      const res = await updateProfileForActor(actor, username, args);
      if (res.ok) {
        dispatchWebhookEvent(actor.userId, username, 'profile.updated', {
          revisionId: res.revisionId,
          changedKeys: Object.keys(args || {}),
        }).catch(() => {});
      }
      return res;
    }
    case 'create_block': {
      const res = await createBlockForActor(actor, username, args);
      if (res.ok) {
        dispatchWebhookEvent(actor.userId, username, 'block.created', {
          block: res.data,
          revisionId: res.revisionId,
        }).catch(() => {});
      }
      return res;
    }
    case 'update_block': {
      const { blockId, ...patch } = args;
      const res = await updateBlockForActor(actor, username, String(blockId || ''), patch);
      if (res.ok) {
        dispatchWebhookEvent(actor.userId, username, 'block.updated', {
          block: res.data,
          revisionId: res.revisionId,
        }).catch(() => {});
      }
      return res;
    }
    case 'delete_block': {
      const res = await deleteBlockForActor(actor, username, String(args.blockId || ''));
      if (res.ok) {
        dispatchWebhookEvent(actor.userId, username, 'block.deleted', {
          deletedId: args.blockId,
          revisionId: res.revisionId,
        }).catch(() => {});
      }
      return res;
    }
    case 'reorder_blocks': {
      const res = await reorderBlocksForActor(actor, username, args.orderedIds);
      if (res.ok) {
        dispatchWebhookEvent(actor.userId, username, 'blocks.reordered', {
          count: Array.isArray(args.orderedIds) ? args.orderedIds.length : 0,
          revisionId: res.revisionId,
        }).catch(() => {});
      }
      return res;
    }
    case 'update_appearance': {
      const res = await updateAppearanceForActor(actor, username, args);
      if (res.ok) {
        dispatchWebhookEvent(actor.userId, username, 'appearance.updated', {
          revisionId: res.revisionId,
        }).catch(() => {});
      }
      return res;
    }
    case 'restore_revision': {
      const res = await restoreRevision(actor, username, String(args.revisionId || ''));
      if (res.ok) {
        dispatchWebhookEvent(actor.userId, username, 'revision.restored', {
          restoredFromId: args.revisionId,
          revisionId: res.revisionId,
        }).catch(() => {});
      }
      return res;
    }
    case 'create_snapshot': {
      const res = await createNamedSnapshot(actor, username, {
        name: String(args.name || ''),
        description: args.description ? String(args.description) : null,
      });
      if (res.ok) {
        dispatchWebhookEvent(actor.userId, username, 'snapshot.created', {
          snapshotId: res.data.id,
          name: res.data.name,
        }).catch(() => {});
      }
      return res;
    }
    case 'restore_snapshot': {
      const res = await restoreNamedSnapshot(actor, username, String(args.snapshotId || ''));
      if (res.ok) {
        dispatchWebhookEvent(actor.userId, username, 'revision.restored', {
          snapshotId: args.snapshotId,
          revisionId: res.revisionId,
        }).catch(() => {});
      }
      return res;
    }
    default:
      return { ok: false, status: 404, error: 'not_found', message: `Unknown tool: ${toolName}` };
  }
}

export async function handleMcpRpc(params: {
  body: any;
  actor: ServiceActorContext;
  username: string;
  client: McpClientRecord;
  origin: string;
}): Promise<{ status: number; payload: any }> {
  const { body, actor, username, client, origin } = params;
  const id = body?.id ?? null;
  const method = String(body?.method || '');
  const rpcParams = (body?.params && typeof body.params === 'object' ? body.params : {}) as Record<string, any>;

  if (body?.jsonrpc !== '2.0' || !method) {
    return {
      status: 400,
      payload: { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request.' } },
    };
  }

  if (method === 'initialize') {
    const requestedVersion = String(rpcParams.protocolVersion || '').trim();
    const supportedVersions = ['2025-11-25', '2025-06-18', '2025-03-26'];
    const negotiatedVersion = supportedVersions.includes(requestedVersion)
      ? requestedVersion
      : '2025-03-26';
    return {
      status: 200,
      payload: {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: negotiatedVersion,
          capabilities: { tools: {} },
          serverInfo: {
            name: 'iveo-mcp',
            version: '1.0.0',
          },
          instructions: `Connected to Iveo account @${username}. Write actions follow the user's permission settings (ask queues for approval).`,
        },
      },
    };
  }

  if (method === 'ping') {
    return { status: 200, payload: { jsonrpc: '2.0', id, result: {} } };
  }

  if (method.startsWith('notifications/') || (body?.id === undefined && method)) {
    return { status: 202, payload: null };
  }

  if (method === 'tools/list') {
    const visible = MCP_TOOLS.filter((t) => isToolVisibleForPermissions(t, client.permissions)).map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    }));
    return {
      status: 200,
      payload: { jsonrpc: '2.0', id, result: { tools: visible } },
    };
  }

  if (method === 'tools/call') {
    const toolName = String(rpcParams.name || '').trim();
    const args =
      rpcParams.arguments && typeof rpcParams.arguments === 'object' && !Array.isArray(rpcParams.arguments)
        ? (rpcParams.arguments as Record<string, any>)
        : {};
    const tool = TOOLS_BY_NAME.get(toolName);
    if (!tool) {
      return {
        status: 200,
        payload: {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: `Unknown tool: ${toolName}` },
        },
      };
    }

    const level = client.permissions[tool.capability] || 'off';
    const isAllowed =
      tool.mode === 'read'
        ? level !== 'off'
        : level === 'allow' || level === 'ask';

    if (!isAllowed) {
      await recordAuditEvent({
        actor,
        username,
        action: `mcp.${toolName}`,
        targetType: tool.capability === 'blocks' ? 'block' : tool.capability === 'appearance' ? 'appearance' : 'profile',
        status: 'denied',
        metadata: { reason: `permission_${level}`, capability: tool.capability },
      });
      return {
        status: 200,
        payload: {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [
              {
                type: 'text',
                text: `Permission denied: "${tool.capability}" is set to "${level}" for ${client.clientName}. The user can change this at ${origin.replace(/\/+$/, '')}/dashboard/settings/mcp.`,
              },
            ],
          },
        },
      };
    }

    // Queue write action when capability permission is 'ask'
    if (tool.mode === 'write' && level === 'ask') {
      const nowIso = new Date().toISOString();
      const summary = summarizeWriteTool(toolName, args);
      const pending: PendingActionRecord = {
        id: generateOpaqueId('pa'),
        userId: actor.userId,
        username,
        clientId: client.clientId,
        clientName: client.clientName,
        toolName,
        capability: tool.capability,
        summary,
        payload: args,
        preview: { toolName, args },
        status: 'pending',
        decidedAt: null,
        createdAt: nowIso,
        expiresAt: new Date(Date.now() + PENDING_ACTION_TTL_MS).toISOString(),
      };
      await storeInsertPendingAction(pending);
      await recordAuditEvent({
        actor,
        username,
        action: `mcp.${toolName}`,
        targetType: tool.capability === 'blocks' ? 'block' : tool.capability === 'appearance' ? 'appearance' : 'profile',
        targetId: pending.id,
        status: 'pending_review',
        metadata: { summary, capability: tool.capability },
      });
      dispatchWebhookEvent(actor.userId, username, 'mcp.action_pending', {
        pendingActionId: pending.id,
        toolName,
        summary,
        clientName: client.clientName,
      }).catch(() => {});

      const reviewUrl = `${origin.replace(/\/+$/, '')}/dashboard/settings/mcp?tab=review`;
      return {
        status: 200,
        payload: {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  {
                    status: 'pending_review',
                    pendingActionId: pending.id,
                    summary,
                    reviewUrl,
                    message: 'Queued for user approval in Iveo.',
                  },
                  null,
                  2
                ),
              },
            ],
          },
        },
      };
    }

    const res = await executeMcpToolDirectly(actor, username, toolName, args);
    if (!res.ok) {
      return {
        status: 200,
        payload: {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: res.message }],
          },
        },
      };
    }

    return {
      status: 200,
      payload: {
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ ok: true, data: res.data, revisionId: res.revisionId || null }, null, 2),
            },
          ],
        },
      },
    };
  }

  return {
    status: 200,
    payload: { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } },
  };
}

export async function listPendingActionsForActor(
  actor: ServiceActorContext,
  status?: PendingActionRecord['status']
): Promise<ServiceResult<PendingActionRecord[]>> {
  if (!actor?.userId) {
    return { ok: false, status: 401, error: 'unauthorized', message: 'Authentication required.' };
  }
  const items = await storeListPendingActionsByUser(actor.userId, status);
  return { ok: true, data: items };
}

export async function decidePendingAction(
  actor: ServiceActorContext,
  actionId: string,
  decision: 'approve' | 'reject'
): Promise<ServiceResult<{ action: PendingActionRecord; result?: any; revisionId?: string | null }>> {
  if (!actor?.userId) {
    return { ok: false, status: 401, error: 'unauthorized', message: 'Authentication required.' };
  }
  const pending = await storeGetPendingActionById(actor.userId, actionId);
  if (!pending) {
    return { ok: false, status: 404, error: 'not_found', message: 'Pending action not found.' };
  }
  if (pending.status !== 'pending') {
    return { ok: false, status: 409, error: 'conflict', message: `Action already ${pending.status}.` };
  }
  if (new Date(pending.expiresAt).getTime() <= Date.now()) {
    const expired = await storeUpdatePendingAction(actor.userId, actionId, 'expired', new Date().toISOString());
    return { ok: false, status: 409, error: 'conflict', message: 'Pending action expired.', details: { action: expired } };
  }

  const nowIso = new Date().toISOString();
  if (decision === 'reject') {
    const updated = await storeUpdatePendingAction(actor.userId, actionId, 'rejected', nowIso);
    await recordAuditEvent({
      actor,
      username: pending.username,
      action: `mcp.${pending.toolName}`,
      targetType: 'mcp_client',
      targetId: actionId,
      status: 'denied',
      metadata: { decision: 'rejected', clientName: pending.clientName, summary: pending.summary },
    });
    return { ok: true, data: { action: updated || { ...pending, status: 'rejected', decidedAt: nowIso } } };
  }

  const execActor: ServiceActorContext = {
    userId: actor.userId,
    email: actor.email,
    emailVerified: actor.emailVerified,
    source: 'mcp',
    actorId: pending.clientId,
    actorLabel: pending.clientName,
    clientId: pending.clientId,
  };
  const execRes = await executeMcpToolDirectly(execActor, pending.username, pending.toolName, pending.payload);
  if (!execRes.ok) {
    return execRes;
  }

  const updated = await storeUpdatePendingAction(actor.userId, actionId, 'approved', nowIso);
  return {
    ok: true,
    revisionId: execRes.revisionId || null,
    data: {
      action: updated || { ...pending, status: 'approved', decidedAt: nowIso },
      result: execRes.data,
      revisionId: execRes.revisionId || null,
    },
  };
}
