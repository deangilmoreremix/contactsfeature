import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createText } from "../_shared/responses.ts";
import { keyForRequest } from "../_shared/userKeys.ts";
import {
  HttpError,
  UUID_RE,
  capJson,
  capString,
  consumeQuota,
  handleError,
  jsonOk,
  newRequestId,
  preflight,
  withCors,
  readJsonLimited,
  requireUser,
} from "../_shared/auth.ts";

Deno.serve(withCors(async (req: Request) => {
  if (req.method === "OPTIONS") return preflight(req);
  const requestId = newRequestId();

  try {
    const auth = await requireUser(req);
    const { task, dealId, workspaceId, options = {}, contact, demo } = await readJsonLimited(req, 200_000);

    if (!task || typeof task !== "string") throw new HttpError(400, "task is required");
    if (dealId !== undefined && dealId !== null && (typeof dealId !== "string" || !UUID_RE.test(dealId))) {
      throw new HttpError(400, "dealId must be a valid UUID");
    }

    // DEMO path: signed-in only, no quota, no API call, no DB read.
    if (demo === true) {
      return jsonOk({
        result: `[demo] Task "${capString(task, 200)}" for deal ${dealId ?? "n/a"}. No live analysis was performed.`,
        model: "demo",
        demo: true,
      }, req);
    }

    await consumeQuota(auth);

    // Ground the task in the deal record through the caller's RLS-bound client; a deal that is not
    // visible to the caller is treated as not found.
    let deal: unknown = null;
    if (dealId) {
      const { data, error } = await auth.userClient.from("deals").select("*").eq("id", dealId).maybeSingle();
      if (error) throw error;
      if (!data) throw new HttpError(404, "Deal not found");
      deal = data;
    }

    const instructions =
      `You are an expert AI sales assistant executing a named deal task for a CRM user. ` +
      `Complete the task using only the supplied deal, contact and option data. ` +
      `If key information is missing, state what is missing instead of inventing facts, figures, names or quotes. ` +
      `Return the finished deliverable as plain text, ready to use.`;

    const input = [
      `Task: ${capString(task, 2000)}`,
      `Deal ID: ${dealId ?? "none"}`,
      `Deal record: ${deal ? capJson(deal, 12000) : "not available"}`,
      contact ? `Contact: ${capJson(contact, 8000)}` : "",
      workspaceId ? `Workspace: ${capString(workspaceId, 100)}` : "",
      `Options: ${capJson(options, 4000)}`,
    ].filter(Boolean).join("\n");

    const result = await createText({ apiKey: await keyForRequest(auth.user.id), tier: "fast", instructions, input, maxOutputTokens: 2000 });
    return jsonOk({ result }, req);
  } catch (error) {
    return handleError(error, requestId, "execute-deal-ai", req);
  }
}));
