import { NextRequest, NextResponse } from 'next/server';
import { getServiceRoleClient, isServiceRoleConfigured } from '@/lib/supabase/server';
import { isSupabaseConfigured } from '@/lib/supabase/songs';
import { requireAdmin, isAuthError } from '@/lib/auth/server';

export const runtime = 'nodejs';

const MAX_AUDIO_SIZE_BYTES = 50 * 1024 * 1024; // 50 MB (Supabase Free tier bucket limit)
const MAX_COVER_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

// ─────────────────────────────────────────────────────────────────────────────
// CARIÑO — Signed Upload URL Generator (Server Route)
// Securely mints a one-time signed upload token for Admin media operations.
// Allows browser clients to upload directly to Supabase Storage without
// routing large binaries through Vercel's 4.5 MB serverless body limit.
// ─────────────────────────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  try {
    const adminRes = await requireAdmin(req);
    if (isAuthError(adminRes)) return adminRes;

    const body = await req.json();
    const { bucket, filename, contentType, fileSize } = body;

    // Validate bucket
    if (bucket !== 'audio' && bucket !== 'covers') {
      return NextResponse.json(
        { error: 'Invalid bucket. Only "audio" and "covers" are permitted.' },
        { status: 400 }
      );
    }

    if (!filename || typeof filename !== 'string') {
      return NextResponse.json(
        { error: 'Filename is required.' },
        { status: 400 }
      );
    }

    if (typeof fileSize === 'number') {
      const limit = bucket === 'audio' ? MAX_AUDIO_SIZE_BYTES : MAX_COVER_SIZE_BYTES;
      if (fileSize > limit) {
        const limitMb = Math.round(limit / (1024 * 1024));
        return NextResponse.json(
          { error: `File size exceeds the ${limitMb} MB storage limit for "${bucket}".` },
          { status: 413 }
        );
      }
    }

    // In local development without Supabase configured or dev session without service role key:
    if (!isSupabaseConfigured() || (adminRes.isDev && !isServiceRoleConfigured())) {
      const mockPath = `${bucket}_local_${Date.now()}_${filename.replace(/[^a-zA-Z0-9.-]/g, '_')}`;
      return NextResponse.json({
        mock: true,
        path: mockPath,
        token: 'local-dev-token',
        signedUrl: '',
      });
    }

    if (!isServiceRoleConfigured()) {
      return NextResponse.json(
        { error: 'Server storage configuration incomplete. SUPABASE_SERVICE_ROLE_KEY is required for signed uploads.' },
        { status: 500 }
      );
    }

    const cleanName = filename.replace(/[^a-zA-Z0-9.-]/g, '_');
    const path = `${bucket}_${Date.now()}_${cleanName}`;

    const supabase = getServiceRoleClient();
    const { data, error } = await supabase.storage
      .from(bucket)
      .createSignedUploadUrl(path);

    if (error || !data) {
      return NextResponse.json(
        { error: error?.message || 'Failed to generate signed upload URL.' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      path: data.path || path,
      token: data.token,
      signedUrl: data.signedUrl,
      contentType,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Internal server error' },
      { status: 500 }
    );
  }
}
