import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'npm:@supabase/supabase-js@2';
import {
  HttpError,
  corsHeaders,
  handleError,
  jsonError,
  jsonOk,
  newRequestId,
  preflight,
  readJsonLimited,
  requireUser,
} from '../_shared/auth.ts';

const METHODS = 'POST, OPTIONS';
const MAX_LIST_LIMIT = 100;
const MAX_DELETE_IDS = 50;

interface UserManagementRequest {
  action: 'list' | 'delete' | 'delete_multiple';
  userId?: string;
  userIds?: string[];
  page?: number;
  limit?: number;
  search?: string;
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === 'number' ? Math.floor(v) : parseInt(String(v ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return preflight(req, METHODS);
  const requestId = newRequestId();

  try {
    // Identity first: any signed-up user has a valid JWT, so the role check below is the real gate.
    const { user } = await requireUser(req);

    // app_metadata is only writable with the service role; user_metadata is user-editable and MUST NOT be trusted.
    if (user.app_metadata?.role !== 'admin') {
      return jsonError(403, 'Forbidden', requestId, req);
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!supabaseUrl || !serviceRoleKey) throw new Error('service role not configured');
    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const requestData = (await readJsonLimited<UserManagementRequest>(req, 64_000)) ?? ({} as UserManagementRequest);
    const { action, userId, userIds, search } = requestData;

    switch (action) {
      case 'list': {
        const page = clampInt(requestData.page, 1, 10_000, 1);
        const limit = clampInt(requestData.limit, 1, MAX_LIST_LIMIT, 50);
        const { data: users, error: listError } = await supabaseAdmin.auth.admin.listUsers({ page, perPage: limit });
        if (listError) throw listError;

        let filteredUsers = users.users;
        if (typeof search === 'string' && search) {
          const searchLower = search.slice(0, 100).toLowerCase();
          filteredUsers = filteredUsers.filter((u) => u.email?.toLowerCase().includes(searchLower));
        }

        // Deliberately no phone / app_metadata / user_metadata in the listing.
        const usersWithDetails = filteredUsers.map((u) => ({
          id: u.id,
          email: u.email,
          created_at: u.created_at,
          last_sign_in_at: u.last_sign_in_at,
          email_confirmed_at: u.email_confirmed_at,
        }));

        return jsonOk({ users: usersWithDetails, total: users.users.length, page, limit }, req);
      }

      case 'delete': {
        if (typeof userId !== 'string' || !userId) {
          return jsonError(400, 'userId is required for delete action', requestId, req);
        }
        if (userId === user.id) return jsonError(400, 'Cannot delete your own account', requestId, req);

        const { error: deleteError } = await supabaseAdmin.auth.admin.deleteUser(userId);
        if (deleteError) throw deleteError;
        return jsonOk({ success: true, message: 'User deleted successfully' }, req);
      }

      case 'delete_multiple': {
        if (!Array.isArray(userIds) || userIds.length === 0) {
          return jsonError(400, 'userIds array is required for delete_multiple action', requestId, req);
        }
        if (userIds.length > MAX_DELETE_IDS) {
          return jsonError(400, `At most ${MAX_DELETE_IDS} users can be deleted per request`, requestId, req);
        }
        if (userIds.some((id) => typeof id !== 'string')) {
          return jsonError(400, 'userIds must be strings', requestId, req);
        }
        if (userIds.includes(user.id)) return jsonError(400, 'Cannot delete your own account', requestId, req);

        const results = { deleted: [] as string[], failed: [] as { id: string; error: string }[] };
        for (const id of userIds) {
          try {
            const { error: deleteError } = await supabaseAdmin.auth.admin.deleteUser(id);
            if (deleteError) {
              console.error(`[admin-user-management] ${requestId} delete failed for ${id}:`, deleteError);
              results.failed.push({ id, error: 'Delete failed' });
            } else {
              results.deleted.push(id);
            }
          } catch (error) {
            console.error(`[admin-user-management] ${requestId} delete threw for ${id}:`, error);
            results.failed.push({ id, error: 'Delete failed' });
          }
        }

        return jsonOk(
          { success: true, deleted: results.deleted.length, failed: results.failed.length, results },
          req,
        );
      }

      default:
        return jsonError(400, 'Invalid action', requestId, req);
    }
  } catch (error) {
    return handleError(error, requestId, 'admin-user-management', req);
  }
});
