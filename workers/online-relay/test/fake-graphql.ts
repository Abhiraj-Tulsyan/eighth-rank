/**
 * A fake of Cloudflare's GraphQL Analytics API, for the Budget's measures
 * (src/usage.ts): no network. It checks the bearer, the query and its
 * variables, records every question, and answers the voice egress of the two
 * windows (split between the SFU and TURN datasets, as Cloudflare keeps them)
 * and the day's Durable Object invocations by type, or fails as a test asks.
 */

import { REQUESTS_QUERY, USAGE_QUERY } from "../src/usage";

export const GRAPHQL_TEST_URL = "https://graphql.test/client/v4/graphql";
export const ACCOUNT_ID = "0123456789abcdef0123456789abcdef";
export const ANALYTICS_TOKEN = "test-analytics-token-0123456789-abcdef_ABCDEF";

/** Cloudflare's measure on, against this fake. */
export const ANALYTICS_ENV = {
  CF_ACCOUNT_ID: ACCOUNT_ID,
  CF_ANALYTICS_TOKEN: ANALYTICS_TOKEN,
  CF_GRAPHQL_URL: GRAPHQL_TEST_URL,
};

/**
 * How the next questions are answered: the totals (`ok`), every dataset
 * empty (`empty`, a month with no calls), sums of null (`null`), GraphQL
 * errors (`errors`), an HTTP error (`http`), an answer of another shape
 * (`shape`), or none until the Budget gives up (`hang`).
 */
export type Mode = "ok" | "empty" | "null" | "errors" | "http" | "shape" | "hang";

export class FakeGraphql {
  readonly questions: { auth: string | null; query: string; variables: Record<string, unknown> }[] = [];
  /** How both questions are answered, unless `requestsMode` says otherwise for the day's requests. */
  mode: Mode = "ok";
  requestsMode: Mode | null = null;
  /** The egress since the 1st of the month and over the last 30 days (bytes, SFU + TURN). */
  month = 0;
  days30 = 0;
  /** The day's invocations by type (`http`, `hibernation`, `alarm`…), as Cloudflare counts them. */
  invocations: Record<string, number> = {};

  async handle(request: Request): Promise<Response> {
    const body = (await request.json()) as { query: string; variables: Record<string, unknown> };
    const auth = request.headers.get("Authorization");
    this.questions.push({ auth, query: body.query, variables: body.variables });
    if (auth !== `Bearer ${ANALYTICS_TOKEN}`) return json(401, { errors: [{ message: "not authorized" }] });
    const requests = body.query === REQUESTS_QUERY;
    if ((body.query !== USAGE_QUERY && !requests) || body.variables.account !== ACCOUNT_ID) {
      return json(200, { data: null, errors: [{ message: "unexpected question" }] });
    }
    const mode = requests ? (this.requestsMode ?? this.mode) : this.mode;
    if (requests && (mode === "ok" || mode === "empty" || mode === "null")) {
      const invocations =
        mode === "ok"
          ? Object.entries(this.invocations).map(([type, n]) => ({
              dimensions: { type },
              sum: { requests: n },
            }))
          : mode === "empty"
            ? []
            : [{ dimensions: { type: "http" }, sum: null }];
      return json(200, { data: { viewer: { accounts: [{ invocations }] } }, errors: null });
    }
    switch (mode) {
      case "hang":
        await new Promise<void>((done) => request.signal.addEventListener("abort", () => done()));
        throw new DOMException("The operation was aborted.", "AbortError");
      case "http":
        return json(500, { errors: [{ message: "internal" }] });
      case "errors":
        return json(200, { data: null, errors: [{ message: "dataset not available for this plan" }] });
      case "shape":
        return json(200, { data: { viewer: { accounts: [] } }, errors: null });
      case "empty":
        return json(200, {
          data: { viewer: { accounts: [{ sfuMonth: [], turnMonth: [], sfu30: [], turn30: [] }] } },
          errors: null,
        });
      case "null":
        return json(200, {
          data: {
            viewer: {
              accounts: [
                {
                  sfuMonth: [{ sum: null }],
                  turnMonth: [{ sum: { egressBytes: null } }],
                  sfu30: [{ sum: null }],
                  turn30: [{ sum: { egressBytes: null } }],
                },
              ],
            },
          },
          errors: null,
        });
      default: {
        // Nine tenths through the SFU, a tenth relayed by TURN.
        const split = (total: number) => [Math.round(total * 0.9), total - Math.round(total * 0.9)];
        const [sfuMonth, turnMonth] = split(this.month);
        const [sfu30, turn30] = split(this.days30);
        const group = (bytes: number | undefined) => [{ sum: { egressBytes: bytes } }];
        return json(200, {
          data: {
            viewer: {
              accounts: [
                {
                  sfuMonth: group(sfuMonth),
                  turnMonth: group(turnMonth),
                  sfu30: group(sfu30),
                  turn30: group(turn30),
                },
              ],
            },
          },
          errors: null,
        });
      }
    }
  }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
