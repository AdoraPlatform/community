import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// --- Webhook signature verification ---

async function verifySignature(
  payload: string,
  signature: string | null,
  secret: string,
): Promise<boolean> {
  if (!signature) return false;

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  const digest = `sha256=${
    Array.from(new Uint8Array(sig))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("")
  }`;

  // Constant-time comparison
  if (digest.length !== signature.length) return false;
  let mismatch = 0;
  for (let i = 0; i < digest.length; i++) {
    mismatch |= digest.charCodeAt(i) ^ signature.charCodeAt(i);
  }
  return mismatch === 0;
}

// --- Map webhook payload to DB row ---

interface DiscussionRow {
  id: string;
  discussion_number: number;
  title: string;
  body: string | null;
  body_html: string | null;
  author_login: string;
  author_avatar_url: string | null;
  category_name: string;
  category_slug: string;
  labels: Array<{ name: string; color: string }>;
  state: string;
  is_answered: boolean;
  html_url: string;
  gh_created_at: string;
  gh_updated_at: string;
  deleted_at: string | null;
}

function mapDiscussion(discussion: Record<string, unknown>): DiscussionRow {
  const user = discussion.user as Record<string, unknown>;
  const category = discussion.category as Record<string, unknown>;
  const labels = (discussion.labels ?? []) as Array<Record<string, unknown>>;

  return {
    id: discussion.node_id as string,
    discussion_number: discussion.number as number,
    title: discussion.title as string,
    body: (discussion.body as string) ?? null,
    body_html: (discussion.body_html as string) ?? null,
    author_login: user.login as string,
    author_avatar_url: (user.avatar_url as string) ?? null,
    category_name: category.name as string,
    category_slug: category.slug as string,
    labels: labels.map((l) => ({
      name: l.name as string,
      color: l.color as string,
    })),
    state: (discussion.state as string) ?? "open",
    is_answered:
      discussion.answer_chosen_at !== null &&
      discussion.answer_chosen_at !== undefined,
    html_url: discussion.html_url as string,
    gh_created_at: discussion.created_at as string,
    gh_updated_at: discussion.updated_at as string,
    deleted_at: null,
  };
}

// --- Main handler ---

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405 });
  }

  const webhookSecret = Deno.env.get("GITHUB_WEBHOOK_SECRET");
  if (!webhookSecret) {
    return new Response("Server misconfigured", { status: 500 });
  }

  // Verify webhook signature
  const body = await req.text();
  const signature = req.headers.get("x-hub-signature-256");
  const valid = await verifySignature(body, signature, webhookSecret);
  if (!valid) {
    return new Response("Invalid signature", { status: 401 });
  }

  // Only handle discussion events
  const event = req.headers.get("x-github-event");
  if (event !== "discussion") {
    return new Response(
      JSON.stringify({ message: "ignored", event }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }

  const payload = JSON.parse(body);
  const action: string = payload.action;

  // Supabase client with service role (bypasses RLS)
  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase = createClient(supabaseUrl, supabaseKey);

  // Soft-delete on "deleted" action
  if (action === "deleted") {
    const nodeId = payload.discussion.node_id;
    const { error } = await supabase
      .from("discussions")
      .update({ deleted_at: new Date().toISOString() })
      .eq("id", nodeId);

    if (error) {
      console.error("Delete error:", error);
      return new Response(JSON.stringify({ error: error.message }), {
        status: 500,
      });
    }
    return new Response(
      JSON.stringify({ message: "soft-deleted", id: nodeId }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }

  // For all other actions: upsert the full discussion row
  const row = mapDiscussion(payload.discussion);
  const { error } = await supabase
    .from("discussions")
    .upsert(row, { onConflict: "id" });

  if (error) {
    console.error("Upsert error:", error);
    return new Response(JSON.stringify({ error: error.message }), {
      status: 500,
    });
  }

  return new Response(
    JSON.stringify({ message: "upserted", action, id: row.id }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
});
