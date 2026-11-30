import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Config } from "../../../infrastructure/src/config.js";
import type { Database } from "../../../infrastructure/src/db/pool.js";
import { canManageProjectLangfuse } from "../security/project-access.js";
import {
  credentialKey,
  openCredential,
  sealCredential,
  type SealedCredential,
} from "../../../infrastructure/src/security/credentials.js";
import {
  allowedEvaluationEndpoint,
  checkEvaluationProfile,
  langfusePublicOnly,
  probeEvaluationTarget,
  type ProbeProfile,
} from "./profile-check.js";
import {
  checkInput,
  inspectInput,
  EvaluationProfileError,
  profileInput,
  type ProfileInput,
  type ProfileSecret,
  type ProfileSettings,
} from "./profile-types.js";

type ProfileRow = {
  id: string;
  project_id: string;
  revision: number;
  settings: ProfileSettings;
  credential: SealedCredential | null;
  checked_at: Date | null;
  check_code: string | null;
};

type VerifiedTarget = "dify_identity_verified" | "langgraph_identity_verified" | "langfuse_read_verified";

function changedApplicationTarget(before: ProfileSettings, next: ProbeProfile) {
  return before.kind === "application" && (
    before.protocol !== (next.protocol ?? "dify") ||
    (before.protocol === "langgraph" && before.assistantId !== next.assistantId)
  );
}

function encryptionKey(config: Config) {
  try {
    return credentialKey(config.modelEncryptionKey);
  } catch {
    throw new EvaluationProfileError(503, "evaluation_encryption_unavailable");
  }
}

function encryptionReady(config: Config) {
  try {
    encryptionKey(config);
    return true;
  } catch {
    return false;
  }
}

function publicProfile(row: ProfileRow) {
  return {
    ...row.settings,
    id: row.id,
    revision: row.revision,
    hasCredential: row.credential !== null,
    check: row.checked_at ? { at: row.checked_at, code: row.check_code } : null,
  };
}

async function currentProfiles(
  db: Pick<Database, "query">,
  projectId: string,
  profileId?: string,
) {
  const { rows } = await db.query<ProfileRow>(
    "SELECT p.id, p.project_id, r.revision, r.settings, r.credential, r.checked_at, r.check_code " +
      "FROM evaluation_profile p JOIN evaluation_profile_revision r ON (r.profile_id,r.revision)=(p.id,p.current_revision) " +
      "WHERE p.project_id=$1 AND ($2::text IS NULL OR p.id=$2) ORDER BY p.created_at,p.id",
    [projectId, profileId ?? null],
  );
  return rows;
}

async function transaction<T>(
  db: Database,
  projectId: string,
  work: (client: PoolClient) => Promise<T>,
) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    // Serialize saves and activation changes for one project, including its first profile.
    const project = await client.query(
      "SELECT id FROM project WHERE id=$1 FOR NO KEY UPDATE",
      [projectId],
    );
    if (!project.rowCount)
      throw new EvaluationProfileError(404, "project_not_found");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function requireDelegatedGrant(client: PoolClient, projectId: string, actorId?: string) {
  if (actorId && !(await canManageProjectLangfuse(client, projectId, actorId, true)))
    throw new EvaluationProfileError(403, "project_langfuse_permission_required");
}

function contextFor(projectId: string, id: string) {
  return "langset-evaluation:" + JSON.stringify([projectId, id]);
}

function replacementSecret(
  kind: ProfileSettings["kind"],
  instruction: Extract<ProfileInput["credential"], { action: "replace" }>,
) {
  if (
    kind === "langfuse"
      ? !instruction.publicKey || instruction.publicKey.includes(":")
      : Boolean(instruction.publicKey)
  )
    throw new EvaluationProfileError(422, "evaluation_credentials_invalid");
  return { publicKey: instruction.publicKey, secret: instruction.secret };
}

function credentialsFor(
  instruction: ProfileInput["credential"],
  settings: ProfileSettings,
  previous: ProfileRow | undefined,
  keyContext: string,
  config: Config,
) {
  if (instruction.action === "clear") return null;
  if (instruction.action === "replace") {
    return sealCredential(
      JSON.stringify(replacementSecret(settings.kind, instruction)),
      encryptionKey(config),
      keyContext,
    );
  }
  if (previous?.credential) {
    const before = previous.settings;
    if (
      before.endpoint !== settings.endpoint ||
      (before.kind === "langfuse" &&
        settings.kind === "langfuse" &&
        before.remoteProjectId !== settings.remoteProjectId) ||
      changedApplicationTarget(before, settings)
    )
      throw new EvaluationProfileError(
        422,
        "evaluation_credentials_destination_changed",
      );
  }
  return previous?.credential ?? null;
}

async function addRevision(
  db: PoolClient,
  profile: Pick<
    ProfileRow,
    "id" | "project_id" | "revision" | "settings" | "credential"
  >,
  actorId: string,
  checkCode: VerifiedTarget | null = null,
) {
  const {
    rows: [saved],
  } = await db.query<{ checked_at: Date | null }>(
    "INSERT INTO evaluation_profile_revision(profile_id,revision,settings,credential,updated_by,check_code,checked_at) VALUES($1,$2,$3,$4,$5,$6,CASE WHEN $6::text IS NOT NULL THEN clock_timestamp() END) RETURNING checked_at",
    [
      profile.id,
      profile.revision,
      profile.settings,
      profile.credential,
      actorId,
      checkCode,
    ],
  );
  await db.query(
    "UPDATE evaluation_profile SET current_revision=$2,enabled=$3 WHERE id=$1",
    [profile.id, profile.revision, profile.settings.enabled],
  );
  await db.query(
    "INSERT INTO audit_event(project_id,actor_id,action,object_type,object_id,details) VALUES($1,$2,'evaluation_profile_saved','evaluation_profile',$3,$4)",
    [
      profile.project_id,
      actorId,
      profile.id,
      {
        revision: profile.revision,
        kind: profile.settings.kind,
        enabled: profile.settings.enabled,
        ...(checkCode && { checkCode }),
      },
    ],
  );
  return publicProfile({
    ...profile,
    checked_at: saved.checked_at,
    check_code: checkCode,
  });
}

export async function evaluationSettings(
  db: Database,
  config: Config,
  projectId: string,
  kind?: ProfileSettings["kind"],
) {
  return {
    profiles: (await currentProfiles(db, projectId))
      .filter((profile) => !kind || profile.settings.kind === kind)
      .map(publicProfile),
    encryptionReady: encryptionReady(config),
  };
}

async function editableProfile(
  db: Pick<Database, "query">,
  projectId: string,
  kind: ProfileSettings["kind"],
  expectedRevision: number,
  profileId?: string,
) {
  const previous = profileId
    ? (await currentProfiles(db, projectId, profileId))[0]
    : undefined;
  if (profileId && previous?.settings.kind !== kind)
    throw new EvaluationProfileError(404, "evaluation_profile_not_found");
  if ((previous?.revision ?? 0) !== expectedRevision)
    throw new EvaluationProfileError(409, "evaluation_profile_conflict");
  return previous;
}

function probeCredential(
  settings: ProbeProfile,
  instruction: ProfileInput["credential"],
  previous: ProfileRow | undefined,
  config: Config,
) {
  if (instruction.action === "replace") {
    encryptionKey(config);
    return replacementSecret(settings.kind, instruction);
  }
  if (settings.protocol === "langgraph" && instruction.action === "preserve" && !previous?.credential)
    return null;
  if (instruction.action !== "preserve" || !previous?.credential)
    throw new EvaluationProfileError(422, "evaluation_credentials_required");
  if (
    settings.endpoint !== previous.settings.endpoint ||
    changedApplicationTarget(previous.settings, settings)
  )
    throw new EvaluationProfileError(
      422,
      "evaluation_credentials_destination_changed",
    );
  try {
    return JSON.parse(
      openCredential(
        previous.credential,
        encryptionKey(config),
        contextFor(previous.project_id, previous.id),
      ),
    ) as ProfileSecret;
  } catch {
    throw new EvaluationProfileError(503, "evaluation_encryption_unavailable");
  }
}

export async function inspectEvaluationProfile(
  db: Database,
  config: Config,
  projectId: string,
  input: unknown,
) {
  const parsed = inspectInput.safeParse(input);
  if (!parsed.success)
    throw new EvaluationProfileError(422, "evaluation_profile_invalid");
  const { expectedRevision, profileId, credential, ...settings } = parsed.data;
  const previous = await editableProfile(
    db,
    projectId,
    settings.kind,
    expectedRevision,
    profileId,
  );
  if (
    previous?.settings.kind === "application" &&
    previous.settings.protocol === "session-http" &&
    !(settings.kind === "application" && settings.protocol)
  )
    throw new EvaluationProfileError(422, "evaluation_profile_invalid");
  settings.endpoint = allowedEvaluationEndpoint(settings.endpoint, config, settings.kind);
  const secret = probeCredential(settings, credential, previous, config);
  const { code, target } = await probeEvaluationTarget(
    settings,
    secret,
    config,
  );
  if (!target) throw new EvaluationProfileError(422, code);
  return {
    target: {
      name: target.name,
      ...(target.assistantId && { assistantId: target.assistantId }),
      ...(target.remoteProjectId && {
        remoteProjectId: target.remoteProjectId,
      }),
    },
  };
}

export async function saveEvaluationProfile(
  db: Database,
  config: Config,
  projectId: string,
  actorId: string,
  input: unknown,
  profileId?: string,
  delegated = false,
) {
  const parsed = profileInput.safeParse(input);
  if (!parsed.success)
    throw new EvaluationProfileError(422, "evaluation_profile_invalid");
  const {
    expectedRevision,
    credential: credentialInput,
    confirmTarget,
    ...settings
  } = parsed.data;
  let checkCode: VerifiedTarget | null = null;
  const automaticTarget =
    settings.kind === "langfuse" || settings.protocol !== "session-http";
  if (credentialInput.action === "clear" && settings.enabled)
    throw new EvaluationProfileError(422, "evaluation_profile_invalid");
  if (settings.enabled && automaticTarget)
    settings.endpoint = allowedEvaluationEndpoint(settings.endpoint, config, settings.kind);
  const observed =
    automaticTarget && settings.enabled
      ? await editableProfile(
          db,
          projectId,
          settings.kind,
          expectedRevision,
          profileId,
        )
      : undefined;
  const before = observed?.settings;
  const activationChanged =
    settings.enabled &&
    automaticTarget &&
    (!before?.enabled ||
      before.endpoint !== settings.endpoint ||
      credentialInput.action !== "preserve" ||
      (settings.kind === "langfuse"
        ? before.kind !== "langfuse" ||
          before.remoteProjectId !== settings.remoteProjectId
        : before.kind !== "application" ||
          changedApplicationTarget(before, settings) ||
          before.name !== settings.name));
  if (confirmTarget || activationChanged || (settings.kind === "application" && settings.protocol === "langgraph" && settings.enabled)) {
    const previous =
      settings.enabled && automaticTarget
        ? observed
        : await editableProfile(
            db,
            projectId,
            settings.kind,
            expectedRevision,
            profileId,
          );
    if (settings.kind === "application" && settings.protocol === "session-http")
      throw new EvaluationProfileError(422, "evaluation_profile_invalid");
    settings.endpoint = allowedEvaluationEndpoint(settings.endpoint, config, settings.kind);
    if (
      credentialInput.action === "preserve" &&
      previous?.settings.kind === "langfuse" &&
      settings.kind === "langfuse" &&
      previous.settings.remoteProjectId !== settings.remoteProjectId
    )
      throw new EvaluationProfileError(
        422,
        "evaluation_credentials_destination_changed",
      );
    const secret = probeCredential(settings, credentialInput, previous, config);
    const code = await checkEvaluationProfile(settings, secret, config);
    if (code !== "dify_identity_verified" && code !== "langgraph_identity_verified" && code !== "langfuse_read_verified")
      throw new EvaluationProfileError(
        code === "evaluation_identity_mismatch" ? 409 : 422,
        code,
      );
    checkCode = code;
  }
  return transaction(db, projectId, async (client) => {
    await requireDelegatedGrant(client, projectId, delegated ? actorId : undefined);
    const previous = await editableProfile(
      client,
      projectId,
      settings.kind,
      expectedRevision,
      profileId,
    );
    if (
      settings.enabled ||
      !previous ||
      previous.settings.endpoint !== settings.endpoint
    )
      settings.endpoint = allowedEvaluationEndpoint(settings.endpoint, config, settings.kind);
    const id =
      previous?.id ?? "evalprofile_" + randomUUID().replaceAll("-", "");
    const credential = credentialsFor(
      credentialInput,
      settings,
      previous,
      contextFor(projectId, id),
      config,
    );
    if (
      settings.enabled &&
      (settings.kind === "langfuse" || settings.protocol === "dify") &&
      !credential
    )
      throw new EvaluationProfileError(422, "evaluation_credentials_required");
    if (settings.enabled && credential) encryptionKey(config);

    if (settings.kind === "langfuse" && settings.enabled) {
      const { rows } = await client.query<{ id: string }>(
        "SELECT id FROM evaluation_profile WHERE project_id=$1 AND kind='langfuse' AND enabled AND id<>$2",
        [projectId, id],
      );
      if (rows[0]) {
        const active = (
          await currentProfiles(client, projectId, rows[0].id)
        )[0];
        await addRevision(
          client,
          {
            ...active,
            revision: active.revision + 1,
            settings: { ...active.settings, enabled: false },
          },
          actorId,
        );
      }
    }
    const revision = expectedRevision + 1;
    if (!previous) {
      await client.query(
        "INSERT INTO evaluation_profile(id,project_id,kind,current_revision,enabled) VALUES($1,$2,$3,$4,false)",
        [id, projectId, settings.kind, revision],
      );
    }
    return addRevision(
      client,
      { id, project_id: projectId, revision, settings, credential },
      actorId,
      checkCode,
    );
  });
}

export async function testEvaluationProfile(
  db: Database,
  config: Config,
  projectId: string,
  profileId: string,
  actorId: string,
  input: unknown,
  kind?: ProfileSettings["kind"],
  delegated = false,
) {
  const parsed = checkInput.safeParse(input);
  if (!parsed.success)
    throw new EvaluationProfileError(422, "evaluation_profile_invalid");
  const [profile] = await currentProfiles(db, projectId, profileId);
  if (!profile || (kind && profile.settings.kind !== kind))
    throw new EvaluationProfileError(404, "evaluation_profile_not_found");
  if (profile.revision !== parsed.data.expectedRevision)
    throw new EvaluationProfileError(409, "evaluation_profile_conflict");
  let secret: ProfileSecret | null = null;
  let failure: "evaluation_encryption_unavailable" | undefined;
  if (
    profile.credential &&
    !(
      profile.settings.kind === "application" &&
      profile.settings.protocol === "session-http"
    )
  ) {
    try {
      secret = JSON.parse(
        openCredential(
          profile.credential,
          encryptionKey(config),
          contextFor(projectId, profileId),
        ),
      ) as ProfileSecret;
    } catch {
      failure = "evaluation_encryption_unavailable";
    }
  }
  const code =
    failure ?? (await checkEvaluationProfile(profile.settings, secret, config));
  return transaction(db, projectId, async (client) => {
    await requireDelegatedGrant(client, projectId, delegated ? actorId : undefined);
    const [current] = await currentProfiles(client, projectId, profileId);
    if (current?.revision !== profile.revision)
      throw new EvaluationProfileError(409, "evaluation_profile_conflict");
    const saved = await client.query<{ checked_at: Date }>(
      "UPDATE evaluation_profile_revision SET checked_at=clock_timestamp(),check_code=$3 WHERE profile_id=$1 AND revision=$2 RETURNING checked_at",
      [profileId, profile.revision, code],
    );
    await client.query(
      "INSERT INTO audit_event(project_id,actor_id,action,object_type,object_id,details) VALUES($1,$2,'evaluation_profile_checked','evaluation_profile',$3,$4)",
      [projectId, actorId, profileId, { revision: profile.revision, code }],
    );
    return publicProfile({
      ...current,
      checked_at: saved.rows[0].checked_at,
      check_code: code,
    });
  });
}

function applicationSettings(profile: ProfileRow | undefined, config: Config) {
  if (
    !profile ||
    profile.settings.kind !== "application" ||
    !profile.settings.enabled ||
    (profile.settings.protocol === "dify" && (!profile.credential || profile.check_code !== "dify_identity_verified")) ||
    (profile.settings.protocol === "langgraph" && profile.check_code !== "langgraph_identity_verified") ||
    (profile.settings.protocol === "session-http" && profile.check_code !== "manual_identity_confirmed")
  )
    throw new EvaluationProfileError(409, "evaluation_application_unavailable");
  try {
    const endpoint = allowedEvaluationEndpoint(
      profile.settings.endpoint,
      config,
    );
    const { secret } = profile.credential ? JSON.parse(
      openCredential(
        profile.credential,
        encryptionKey(config),
        contextFor(profile.project_id, profile.id),
      ),
    ) as ProfileSecret : { secret: "" };
    if (!secret && profile.settings.protocol === "dify") throw new Error("credentials");
    return {
      id: profile.id,
      revision: profile.revision,
      name: profile.settings.name,
      timeoutSeconds: profile.settings.timeoutSeconds,
      concurrency: profile.settings.concurrency,
      protocol: profile.settings.protocol,
      ...(profile.settings.protocol === "langgraph" && { assistantId: profile.settings.assistantId }),
      multiTurn: profile.settings.multiTurn,
      endpoint,
      secret,
    };
  } catch {
    throw new EvaluationProfileError(409, "evaluation_application_unavailable");
  }
}

// A rotated application credential may still be present in the frozen run's scores.
export async function evaluationRunRedactionSecrets(
  db: Pick<Database, "query">,
  config: Config,
  projectId: string,
  applicationId: string,
  revision: number,
) {
  const {
    rows: [frozen],
  } = await db.query<{ credential: SealedCredential | null; settings: ProfileSettings }>(
    `SELECT r.credential,r.settings FROM evaluation_profile p
     JOIN evaluation_profile_revision r ON r.profile_id=p.id
     WHERE p.project_id=$1 AND p.kind='application' AND p.id=$2 AND r.revision=$3`,
    [projectId, applicationId, revision],
  );
  if (frozen?.settings.kind === "application" && frozen.settings.protocol !== "dify" && !frozen.credential) return [];
  if (!frozen?.credential)
    throw new EvaluationProfileError(409, "evaluation_scores_unavailable");
  try {
    const { secret } = JSON.parse(
      openCredential(
        frozen.credential,
        encryptionKey(config),
        contextFor(projectId, applicationId),
      ),
    ) as ProfileSecret;
    if (!secret) throw new Error("credentials");
    return [secret];
  } catch {
    throw new EvaluationProfileError(409, "evaluation_scores_unavailable");
  }
}

export async function openEvaluationApplication(
  db: Pick<Database, "query">,
  config: Config,
  projectId: string,
  id: string,
) {
  return applicationSettings((await currentProfiles(db, projectId, id))[0], config);
}

export async function evaluationOptions(
  db: Database,
  config: Config,
  projectId: string,
) {
  const { rows } = await db.query<{
    id: string;
    current_revision: number;
    endpoint: string;
    check_code: string | null;
    credential: SealedCredential | null;
  }>(
    "SELECT p.id,p.current_revision,r.credential,r.settings->>'endpoint' AS endpoint,r.check_code FROM evaluation_profile p " +
      "JOIN evaluation_profile_revision r ON (r.profile_id,r.revision)=(p.id,p.current_revision) " +
      "WHERE p.project_id=$1 AND p.kind='langfuse' AND p.enabled",
    [projectId],
  );
  const profile = rows[0];
  let readChecked = false;
  if (profile?.check_code === "langfuse_read_verified" && profile.credential) {
    try {
      allowedEvaluationEndpoint(profile.endpoint, config, "langfuse");
      openCredential(
        profile.credential,
        encryptionKey(config),
        contextFor(projectId, profile.id),
      );
      readChecked = true;
    } catch {
      // Deployment changed the key or removed the endpoint after the last check.
    }
  }
  const applications = (await currentProfiles(db, projectId)).flatMap(
    (candidate) => {
      try {
        const { id, revision, name, timeoutSeconds, concurrency, protocol, multiTurn, assistantId } =
          applicationSettings(candidate, config);
        return [
          { id, revision, name, timeoutSeconds, concurrency, protocol, multiTurn, ...(assistantId && { assistantId }) },
        ];
      } catch {
        return [];
      }
    },
  );
  return {
    applications,
    connection: profile
      ? { id: profile.id, revision: profile.current_revision, readChecked }
      : null,
  };
}

export async function openEvaluationLangfuse(
  db: Pick<Database, "query">,
  config: Config,
  projectId: string,
) {
  const { rows } = await db.query<{ id: string }>(
    "SELECT id FROM evaluation_profile WHERE project_id=$1 AND kind='langfuse' AND enabled",
    [projectId],
  );
  const [row] = rows[0] ? await currentProfiles(db, projectId, rows[0].id) : [];
  if (
    !row ||
    row.settings.kind !== "langfuse" ||
    !row.settings.enabled ||
    row.check_code !== "langfuse_read_verified" ||
    !row.credential
  )
    throw new EvaluationProfileError(409, "evaluation_connection_required");
  const endpoint = allowedEvaluationEndpoint(row.settings.endpoint, config, "langfuse");
  let secret: ProfileSecret;
  try {
    secret = JSON.parse(
      openCredential(
        row.credential,
        encryptionKey(config),
        contextFor(projectId, row.id),
      ),
    ) as ProfileSecret;
  } catch {
    throw new EvaluationProfileError(409, "evaluation_connection_required");
  }
  if (!secret.publicKey || !secret.secret)
    throw new EvaluationProfileError(409, "evaluation_connection_required");
  return {
    id: row.id,
    revision: row.revision,
    endpoint,
    publicOnly: langfusePublicOnly(endpoint, config),
    remoteProjectId: row.settings.remoteProjectId,
    publicKey: secret.publicKey,
    secretKey: secret.secret,
  };
}
