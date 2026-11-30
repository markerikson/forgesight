import { type } from "arktype";

type Schema<T> = (data: unknown) => T | InstanceType<typeof type.errors>;

export function badRequest(message: string): Response {
  return Response.json({ error: "bad_request", message }, { status: 400 });
}

/** Reads a JSON request body and validates it; returns the value, or a 400 response describing the problem. */
export async function readBody<T>(req: Request, schema: Schema<T>): Promise<T | Response> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return badRequest("body must be JSON");
  }
  const out = schema(raw);
  return out instanceof type.errors ? badRequest(out.summary) : out;
}
