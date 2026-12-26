import path from 'node:path';
import fs from 'node:fs';
import { dbGetProfile, dbVerifyOwnership, dbSaveProfile } from './_lib/azureSql.ts';
import { resolveVerifiedWebRequestActor } from './_lib/clerkAuth.ts';

export const dynamic = 'force-dynamic';

const AVATAR_DIR = path.resolve(process.cwd(), 'data', 'avatars');

export async function POST(request: Request): Promise<Response> {
  try {
    const actor = await resolveVerifiedWebRequestActor(request);
    if (!actor.authenticated || !actor.userId) {
      return Response.json(
        { error: actor.error || 'unauthorized', message: 'Authentication required to upload images.' },
        { status: 401 }
      );
    }

    let body: any = {};
    try {
      body = await request.json();
    } catch {
      body = {};
    }

    const username = String(body.username || '').replace(/^@+/, '').toLowerCase().trim();
    const dataUrl = body.dataUrl as string;
    const verifiedEmail = actor.emailVerified ? actor.email : null;
    const blockId = String(body.blockId || '').trim();

    if (!username) {
      return Response.json({ error: 'missing_username' }, { status: 400 });
    }

    if (!dataUrl || typeof dataUrl !== 'string') {
      return Response.json({ error: 'missing_data_url' }, { status: 400 });
    }

    const existing = await dbGetProfile(username);
    if (existing) {
      const authorized = await dbVerifyOwnership(username, actor.userId, verifiedEmail);
      if (!authorized) {
        return Response.json(
          { error: 'unauthorized', message: 'You are not authorized to update images for this page.' },
          { status: 403 }
        );
      }
    }

    if (!fs.existsSync(AVATAR_DIR)) {
      fs.mkdirSync(AVATAR_DIR, { recursive: true });
    }

    const matches = dataUrl.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/);
    if (!matches || matches.length !== 3) {
      return Response.json({ error: 'invalid_data_url' }, { status: 400 });
    }

    const buffer = Buffer.from(matches[2], 'base64');
    const safeBlockId = blockId ? blockId.replace(/[^a-zA-Z0-9_-]/g, '') : '';
    const fileName = safeBlockId ? `${username}_${safeBlockId}.jpg` : `${username}.jpg`;
    const avatarFile = path.join(AVATAR_DIR, fileName);
    fs.writeFileSync(avatarFile, buffer);

    const avatarUrl = safeBlockId
      ? `/api/avatar?u=${encodeURIComponent(username)}&b=${encodeURIComponent(safeBlockId)}&v=${Date.now()}`
      : `/api/avatar?u=${encodeURIComponent(username)}&v=${Date.now()}`;

    // Only update profile's avatarUrl if this was a profile avatar upload, not a link thumbnail
    if (!safeBlockId) {
      await dbSaveProfile(
        {
          userId: existing?.userId || actor.userId,
          username,
          displayName: existing?.displayName || username,
          bio: existing?.bio || '',
          avatarUrl,
          avatarType: 'uploaded',
          avatarId: null,
          vibeId: existing?.vibeId || 'clean',
          buttonShape: existing?.buttonShape || 'rounded',
          socials: existing?.socials || {},
          socialsPosition: existing?.socialsPosition || 'top',
          primaryEmail: existing?.primaryEmail ?? verifiedEmail ?? null,
          plan: existing?.plan || 'free',
          hideFooter: existing?.hideFooter,
          hideFromSearch: existing?.hideFromSearch,
        },
        { allowPrivilegedFields: false }
      );
    }

    return Response.json({ ok: true, avatarUrl, avatarType: 'uploaded', avatarId: null }, { status: 200 });
  } catch (err: any) {
    return Response.json({ error: 'upload_failed', message: err?.message }, { status: 500 });
  }
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const username = (url.searchParams.get('u') || url.searchParams.get('username') || '').toLowerCase().trim();
  const blockId = (url.searchParams.get('b') || url.searchParams.get('blockId') || '').trim();

  if (!username) {
    return new Response(null, { status: 400 });
  }

  const safeBlockId = blockId ? blockId.replace(/[^a-zA-Z0-9_-]/g, '') : '';
  const fileName = safeBlockId ? `${username}_${safeBlockId}.jpg` : `${username}.jpg`;
  const avatarFile = path.join(AVATAR_DIR, fileName);

  if (fs.existsSync(avatarFile)) {
    const data = fs.readFileSync(avatarFile);
    return new Response(data, {
      status: 200,
      headers: {
        'Content-Type': 'image/jpeg',
        'Cache-Control': 'public, max-age=120, stale-while-revalidate=86400',
      },
    });
  }

  return new Response(null, { status: 404 });
}
