import { z } from "zod";

export class EvaluationProfileError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

const secret = z
  .string()
  .trim()
  .min(1)
  .max(8192)
  .regex(/^[\x21-\x7e]+$/u);
const credential = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("preserve") }),
  z.strictObject({ action: z.literal("clear") }),
  z.strictObject({
    action: z.literal("replace"),
    publicKey: secret.optional(),
    secret,
  }),
]);
const fields = {
  name: z.string().trim().min(1).max(80),
  endpoint: z.string().trim().min(1).max(2048),
  enabled: z.boolean(),
  expectedRevision: z.number().int().min(0).max(2147483646),
  credential,
  confirmTarget: z.literal(true).optional(),
};
export const profileInput = z.discriminatedUnion("kind", [
  z.strictObject({
    ...fields,
    kind: z.literal("application"),
    protocol: z.enum(["dify", "session-http"]),
    multiTurn: z.boolean(),
    identityConfirmed: z.boolean().default(false),
    timeoutSeconds: z.number().int().min(1).max(120),
    concurrency: z.number().int().min(1).max(2),
  }),
  z.strictObject({
    ...fields,
    kind: z.literal("langfuse"),
    remoteProjectId: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[a-zA-Z0-9_-]+$/u),
  }),
]);
export type ProfileInput = z.infer<typeof profileInput>;
type Stored<T> = T extends ProfileInput
  ? Omit<T, "expectedRevision" | "credential" | "confirmTarget">
  : never;
export type ProfileSettings = Stored<ProfileInput>;
export type ProfileSecret = { publicKey?: string; secret: string };
export const inspectInput = z.strictObject({
  kind: z.enum(["application", "langfuse"]),
  endpoint: fields.endpoint,
  credential,
  expectedRevision: fields.expectedRevision,
  profileId: z.string().min(1).max(100).optional(),
});
export const checkInput = z.strictObject({
  expectedRevision: fields.expectedRevision.min(1),
});
