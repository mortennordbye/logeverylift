import { MAX_BATCH, MAX_MS, MEASURE_NAMES } from "@/lib/phone-speed/measures";
import { PAGE_ROUTES } from "@/lib/phone-speed/routes";
import { chatRequestProblem } from "@/lib/utils/coach-chat";
import { getOptionalSession } from "@/lib/utils/session";
import { z } from "zod";

/** A batch is at most 40 short measures: far under this. */
const MAX_BYTES = 8_000;

const batchSchema = z.object({
  m: z
    .array(
      z.object({
        n: z.enum(MEASURE_NAMES),
        p: z.enum(PAGE_ROUTES),
        v: z.number().min(0).max(MAX_MS),
      }),
    )
    .min(1)
    .max(MAX_BATCH),
});

/**
 * Phone speed numbers from an admin's phone (src/components/features/PhoneSpeed.tsx).
 * Each measure becomes one log line in Loki, kept 7 days like the other server
 * logs; the Grafana "Phone speed" dashboard reads them. Only the measure name,
 * the route pattern and the value: no user, no path, no ids.
 *
 * Checked as the coach chat's route is: logged in (401), an admin (403), and
 * from the app's own page (403), so another site cannot post with the cookie.
 */
export async function POST(req: Request) {
  const session = await getOptionalSession();
  const problem = chatRequestProblem({
    loggedIn: Boolean(session),
    allowed: session?.user.role === "admin",
    origin: req.headers.get("origin"),
    host: req.headers.get("x-forwarded-host") ?? req.headers.get("host"),
  });
  if (problem) return new Response(null, { status: problem.status });

  const text = await req.text();
  if (text.length > MAX_BYTES) return new Response(null, { status: 413 });
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return new Response(null, { status: 400 });
  }
  const parsed = batchSchema.safeParse(json);
  if (!parsed.success) return new Response(null, { status: 400 });

  for (const m of parsed.data.m) console.info(`[phone-speed] n=${m.n} p="${m.p}" v=${m.v}`);
  return new Response(null, { status: 204 });
}
