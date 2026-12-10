import { PLAYER_PUBLIC_MEDIA_BASE_URL } from "@/config/player";

export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return Response.json({ error: "CRON_SECRET is not configured." }, { status: 500 });
  }

  if (request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return Response.json({ error: "Unauthorized." }, { status: 401 });
  }

  const heartbeatUrl = new URL(`${PLAYER_PUBLIC_MEDIA_BASE_URL}/lyrics/amoeba.lrc`);
  heartbeatUrl.searchParams.set("keepalive", Date.now().toString());

  const response = await fetch(heartbeatUrl, { cache: "no-store" });
  if (!response.ok) {
    return Response.json(
      { error: `Supabase Storage responded with HTTP ${response.status}.` },
      { status: 502 }
    );
  }

  await response.arrayBuffer();
  return Response.json({ success: true });
}
